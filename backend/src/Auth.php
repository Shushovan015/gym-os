<?php
declare(strict_types=1);

require_once __DIR__ . '/Totp.php';

final class Auth
{
    public const SESSION_NAME = '__Host-gym';
    public const TRUSTED_COOKIE = '__Host-gym-trusted';
    private const TRUSTED_SECONDS = 30 * 86400;
    private const TRUSTED_ROTATION_GRACE_SECONDS = 60;
    private const IDLE_SECONDS = 1800;
    private const SESSION_SECONDS = 43200;
    private const RATE_WINDOW = 900;
    private const MFA_PENDING_SECONDS = 300;
    private const RECOVERY_CODE_COUNT = 10;
    private const MFA_ISSUER = 'A&A Health Club';

    public function __construct(private PDO $db)
    {
    }

    public static function startSession(): void
    {
        if (!session_start([
            'name' => self::SESSION_NAME,
            'cache_limiter' => '',
            'use_strict_mode' => 1,
            'use_only_cookies' => 1,
            'cookie_secure' => true,
            'cookie_httponly' => true,
            'cookie_samesite' => 'Lax',
            'cookie_path' => '/',
            'cookie_domain' => '',
        ])) {
            throw new RuntimeException('Session could not be opened.');
        }
    }

    public static function email(mixed $value): ?string
    {
        if (!is_string($value)) {
            return null;
        }
        $email = strtolower(trim($value));
        return strlen($email) <= 254 && filter_var($email, FILTER_VALIDATE_EMAIL) !== false
            ? $email : null;
    }

    public static function csrf(): string
    {
        return $_SESSION['csrf'] ??= bin2hex(random_bytes(32));
    }

    public static function acceptsCsrf(mixed $token): bool
    {
        return is_string($token) && isset($_SESSION['csrf']) && hash_equals($_SESSION['csrf'], $token);
    }

    public function user(): ?array
    {
        $now = time();
        if (!isset($_SESSION['account'])) {
            return null;
        }
        if ($now - $_SESSION['last_seen'] >= self::IDLE_SECONDS ||
            $now - $_SESSION['signed_in'] >= self::SESSION_SECONDS) {
            $this->clearIdentity();
            return null;
        }
        $statement = $this->db->prepare('SELECT id, email, role, session_version FROM admin_accounts WHERE id = ? AND enabled = 1');
        $statement->execute([$_SESSION['account']]);
        $account = $statement->fetch(PDO::FETCH_ASSOC);
        if (!$account || (int) $account['session_version'] !== $_SESSION['version']
            || $account['role'] !== ($_SESSION['role_at_login'] ?? null)) {
            $this->clearIdentity();
            return null;
        }
        $_SESSION['last_seen'] = $now;
        unset($account['session_version']);
        return $account;
    }

    public function login(array $input, string $ip): int
    {
        $email = self::email($input['email'] ?? null);
        $password = $input['password'] ?? null;
        if (!$this->consumeAttempts($email, $ip)) {
            return 429;
        }
        if ($email === null || !is_string($password) || strlen($password) > 72 || str_contains($password, "\0")) {
            return 401;
        }
        $statement = $this->db->prepare('SELECT id, password_hash, session_version, role, totp_enabled FROM admin_accounts WHERE email = ? AND enabled = 1');
        $statement->execute([$email]);
        $account = $statement->fetch(PDO::FETCH_ASSOC);
        $fallback = '$2y$10$C6UzMDM.H6dfI/f/IKcEe.6ijgN.4Ml.qeEOGuZK1acExq/L9Bz0e';
        if (!password_verify($password, $account['password_hash'] ?? $fallback) || !$account) {
            return 401;
        }
        $this->clearIdentity();
        if ((int) $account['totp_enabled'] === 1 && $this->useTrustedDevice($account['id'])) {
            // Password plus a valid trusted-browser cookie: skip the code
            // step. The cookie token was rotated inside useTrustedDevice().
            audit($this->db, 'auth.mfa.trusted_device_used', $account['id']);
            audit($this->db, 'auth.login', $account['id']);
            $this->establishSession($account['id'], (int) $account['session_version'], $account['role']);
            return 200;
        }
        if ((int) $account['totp_enabled'] === 1) {
            // Password accepted, second factor still required. The pending
            // session carries no 'account' key, so user() returns null and
            // every protected route rejects it until the code is verified.
            $_SESSION['mfa_account'] = $account['id'];
            $_SESSION['mfa_version'] = (int) $account['session_version'];
            $_SESSION['mfa_role'] = $account['role'];
            $_SESSION['mfa_expires'] = time() + self::MFA_PENDING_SECONDS;
            return 202;
        }
        audit($this->db, 'auth.login', $account['id']);
        $this->establishSession($account['id'], (int) $account['session_version'], $account['role']);
        return 200;
    }

    public function mfaPending(): bool
    {
        if (!isset($_SESSION['mfa_account'])) {
            return false;
        }
        if (time() >= (int) ($_SESSION['mfa_expires'] ?? 0)) {
            $this->clearIdentity();
            return false;
        }
        return true;
    }

    /** Second login step: TOTP code or single-use recovery code. */
    public function verifyMfa(array $input, string $userAgent = ''): int
    {
        if (!$this->mfaPending()) {
            return 401;
        }
        $accountId = $_SESSION['mfa_account'];
        // Account-scoped throttle; the IP was already counted at the password step.
        if (!$this->consumeLimits(['mfa:' . $accountId => 10])) {
            return 429;
        }
        $statement = $this->db->prepare(
            'SELECT id, role, session_version, totp_secret, totp_enabled, totp_last_counter
             FROM admin_accounts WHERE id = ? AND enabled = 1'
        );
        $statement->execute([$accountId]);
        $account = $statement->fetch(PDO::FETCH_ASSOC);
        if (!$account || (int) $account['totp_enabled'] !== 1
            || (int) $account['session_version'] !== (int) $_SESSION['mfa_version']
            || $account['role'] !== $_SESSION['mfa_role']) {
            $this->clearIdentity();
            return 401;
        }
        $code = $input['code'] ?? null;
        $counter = is_string($account['totp_secret']) ? Totp::verify($account['totp_secret'], $code) : null;
        $accepted = false;
        if ($counter !== null) {
            // Reject replay of a code from an already-used time step. The
            // conditional update makes consumption atomic, so concurrent
            // requests cannot both accept the same code.
            $consume = $this->db->prepare(
                'UPDATE admin_accounts SET totp_last_counter = ?
                 WHERE id = ? AND (totp_last_counter IS NULL OR totp_last_counter < ?)'
            );
            $consume->execute([$counter, $accountId, $counter]);
            $accepted = $consume->rowCount() === 1;
        } elseif ($this->consumeRecoveryCode($accountId, $code)) {
            $accepted = true;
        }
        if (!$accepted) {
            audit($this->db, 'auth.mfa.failure', $accountId);
            return 401;
        }
        // A successful second factor clears the attempt counter, so earlier
        // legitimate logins do not eat into the throttling allowance.
        $this->db->prepare('DELETE FROM login_limits WHERE scope_key = ?')
            ->execute([hash('sha256', 'mfa:' . $accountId)]);
        audit($this->db, 'auth.mfa.success', $accountId);
        if (($input['trustDevice'] ?? null) === true) {
            $this->addTrustedDevice($accountId, $userAgent);
        }
        audit($this->db, 'auth.login', $accountId);
        $version = (int) $account['session_version'];
        $role = $account['role'];
        $this->clearIdentity();
        $this->establishSession($accountId, $version, $role);
        return 200;
    }

    public function mfaStatus(string $accountId): array
    {
        $statement = $this->db->prepare('SELECT totp_enabled FROM admin_accounts WHERE id = ?');
        $statement->execute([$accountId]);
        $enabled = (int) $statement->fetchColumn() === 1;
        $remaining = 0;
        if ($enabled) {
            $codes = $this->db->prepare(
                'SELECT COUNT(*) FROM admin_recovery_codes WHERE account_id = ? AND used_at IS NULL'
            );
            $codes->execute([$accountId]);
            $remaining = (int) $codes->fetchColumn();
        }
        return ['enabled' => $enabled, 'recoveryCodesRemaining' => $remaining];
    }

    /** Begin enrolment: store a pending secret, return it for the authenticator app. */
    public function startMfaEnrolment(string $accountId): array
    {
        $statement = $this->db->prepare('SELECT email, totp_enabled FROM admin_accounts WHERE id = ? AND enabled = 1');
        $statement->execute([$accountId]);
        $account = $statement->fetch(PDO::FETCH_ASSOC);
        if (!$account) {
            return [401, ['error' => 'Administrator access is required.']];
        }
        if ((int) $account['totp_enabled'] === 1) {
            return [409, ['error' => 'Two-factor authentication is already enabled. Disable it before enrolling again.']];
        }
        $secret = Totp::generateSecret();
        $this->db->prepare('UPDATE admin_accounts SET totp_pending_secret = ? WHERE id = ?')
            ->execute([$secret, $accountId]);
        audit($this->db, 'auth.mfa.enrol_started', $accountId);
        return [200, [
            'secret' => $secret,
            'otpauthUrl' => Totp::otpauthUrl(self::MFA_ISSUER, $account['email'], $secret),
        ]];
    }

    /** Confirm enrolment with password re-authentication plus a code from the app; returns recovery codes once. */
    public function confirmMfaEnrolment(string $accountId, array $input): array
    {
        if (!$this->consumeLimits(['mfa-enrol-confirm:' . $accountId => 10])) {
            return [429, ['error' => 'Try again later.']];
        }
        $statement = $this->db->prepare(
            'SELECT password_hash, totp_enabled, totp_pending_secret FROM admin_accounts WHERE id = ? AND enabled = 1'
        );
        $statement->execute([$accountId]);
        $account = $statement->fetch(PDO::FETCH_ASSOC);
        if (!$account || (int) $account['totp_enabled'] === 1 || !is_string($account['totp_pending_secret'])) {
            return [409, ['error' => 'Start two-factor enrolment again.']];
        }
        // Step-up: a hijacked session alone must not be able to enrol an
        // attacker's authenticator; the account password is required again.
        $password = $input['password'] ?? null;
        if (!is_string($password) || strlen($password) > 72 || str_contains($password, "\0")
            || !password_verify($password, $account['password_hash'])) {
            audit($this->db, 'auth.mfa.failure', $accountId);
            return [401, ['error' => 'Password did not match.']];
        }
        $counter = Totp::verify($account['totp_pending_secret'], $input['code'] ?? null);
        if ($counter === null) {
            audit($this->db, 'auth.mfa.failure', $accountId);
            return [401, ['error' => 'That code did not match. Check the time on your phone and try the next code.']];
        }
        $recoveryCodes = [];
        $this->db->beginTransaction();
        try {
            // Enabling MFA invalidates other sessions, which never passed a
            // second factor; the current session adopts the new version.
            $this->db->prepare(
                'UPDATE admin_accounts SET totp_secret = totp_pending_secret, totp_pending_secret = NULL,
                 totp_enabled = 1, totp_last_counter = ?, session_version = session_version + 1 WHERE id = ?'
            )->execute([$counter, $accountId]);
            $this->db->prepare('DELETE FROM admin_recovery_codes WHERE account_id = ?')->execute([$accountId]);
            // Fresh enrolment starts with no trusted browsers.
            $this->db->prepare('DELETE FROM admin_trusted_devices WHERE account_id = ?')->execute([$accountId]);
            $insert = $this->db->prepare('INSERT INTO admin_recovery_codes (account_id, code_hash) VALUES (?, ?)');
            for ($i = 0; $i < self::RECOVERY_CODE_COUNT; $i++) {
                $recoveryCode = Totp::generateRecoveryCode();
                $recoveryCodes[] = $recoveryCode;
                $insert->execute([$accountId, hash('sha256', Totp::normalizeRecoveryCode($recoveryCode))]);
            }
            audit($this->db, 'auth.mfa.enabled', $accountId);
            $this->db->commit();
        } catch (Throwable $error) {
            $this->db->rollBack();
            throw $error;
        }
        $this->refreshOwnSessionVersion($accountId);
        self::clearTrustedCookie();
        return [200, ['enabled' => true, 'recoveryCodes' => $recoveryCodes]];
    }

    /** Disable MFA; requires the account password plus a current code. */
    public function disableMfa(string $accountId, array $input): array
    {
        if (!$this->consumeLimits(['mfa-disable:' . $accountId => 10])) {
            return [429, ['error' => 'Try again later.']];
        }
        $statement = $this->db->prepare(
            'SELECT password_hash, totp_secret, totp_enabled, totp_last_counter FROM admin_accounts WHERE id = ? AND enabled = 1'
        );
        $statement->execute([$accountId]);
        $account = $statement->fetch(PDO::FETCH_ASSOC);
        $password = $input['password'] ?? null;
        $code = $input['code'] ?? null;
        $passwordOk = $account && is_string($password) && strlen($password) <= 72
            && password_verify($password, $account['password_hash']);
        $counter = $account && (int) $account['totp_enabled'] === 1 && is_string($account['totp_secret'])
            ? Totp::verify($account['totp_secret'], $code) : null;
        // Same replay rule as login: a code already consumed (for example
        // at sign-in) cannot be reused here within its validity window.
        $codeOk = $counter !== null
            && ($account['totp_last_counter'] === null || $counter > (int) $account['totp_last_counter']);
        if (!$passwordOk || (!$codeOk && !$this->recoveryCodeMatches($accountId, $code))) {
            audit($this->db, 'auth.mfa.failure', $accountId);
            return [401, ['error' => 'Password or code did not match.']];
        }
        $this->db->beginTransaction();
        try {
            $this->db->prepare(
                'UPDATE admin_accounts SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled = 0,
                 totp_last_counter = NULL, session_version = session_version + 1 WHERE id = ?'
            )->execute([$accountId]);
            $this->db->prepare('DELETE FROM admin_recovery_codes WHERE account_id = ?')->execute([$accountId]);
            $this->db->prepare('DELETE FROM admin_trusted_devices WHERE account_id = ?')->execute([$accountId]);
            audit($this->db, 'auth.mfa.disabled', $accountId);
            $this->db->commit();
        } catch (Throwable $error) {
            $this->db->rollBack();
            throw $error;
        }
        $this->refreshOwnSessionVersion($accountId);
        self::clearTrustedCookie();
        return [200, ['enabled' => false]];
    }

    /** Trusted browsers for the Settings Security tab. */
    public function trustedDevices(string $accountId): array
    {
        $this->db->prepare('DELETE FROM admin_trusted_devices WHERE account_id = ? AND expires_at <= NOW()')
            ->execute([$accountId]);
        $statement = $this->db->prepare(
            'SELECT id, label, created_at, last_used_at, expires_at, token_hash, previous_token_hash
             FROM admin_trusted_devices WHERE account_id = ? ORDER BY last_used_at DESC'
        );
        $statement->execute([$accountId]);
        $currentHash = self::trustedCookieHash();
        $devices = [];
        foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $devices[] = [
                'id' => (int) $row['id'],
                'label' => $row['label'],
                'createdAt' => $row['created_at'],
                'lastUsedAt' => $row['last_used_at'],
                'expiresAt' => $row['expires_at'],
                'current' => $currentHash !== null
                    && (hash_equals($row['token_hash'], $currentHash)
                        || ($row['previous_token_hash'] !== null && hash_equals($row['previous_token_hash'], $currentHash))),
            ];
        }
        return ['devices' => $devices];
    }

    public function revokeTrustedDevice(string $accountId, array $input): array
    {
        $id = $input['id'] ?? null;
        if (!is_int($id) || $id < 1) {
            return [422, ['error' => 'Choose a trusted browser to revoke.']];
        }
        $statement = $this->db->prepare(
            'SELECT token_hash, previous_token_hash FROM admin_trusted_devices WHERE id = ? AND account_id = ?'
        );
        $statement->execute([$id, $accountId]);
        $device = $statement->fetch(PDO::FETCH_ASSOC);
        if (!$device) {
            return [404, ['error' => 'That trusted browser was not found.']];
        }
        $this->db->prepare('DELETE FROM admin_trusted_devices WHERE id = ? AND account_id = ?')
            ->execute([$id, $accountId]);
        audit($this->db, 'auth.mfa.trusted_device_revoked', $accountId);
        $currentHash = self::trustedCookieHash();
        if ($currentHash !== null
            && (hash_equals($device['token_hash'], $currentHash)
                || ($device['previous_token_hash'] !== null && hash_equals($device['previous_token_hash'], $currentHash)))) {
            self::clearTrustedCookie();
        }
        return [200, $this->trustedDevices($accountId)];
    }

    public function revokeAllTrustedDevices(string $accountId): array
    {
        $this->db->prepare('DELETE FROM admin_trusted_devices WHERE account_id = ?')->execute([$accountId]);
        audit($this->db, 'auth.mfa.trusted_devices_revoked_all', $accountId);
        self::clearTrustedCookie();
        return [200, ['devices' => []]];
    }

    /**
     * Validate the trusted-browser cookie for this account and rotate its
     * token. Returns true when the code step may be skipped. The previous
     * token stays valid for a short grace window so concurrent tabs do not
     * invalidate each other; the tradeoff is that a just-rotated token can
     * be replayed for up to that window, still requiring the password.
     */
    private function useTrustedDevice(string $accountId): bool
    {
        $hash = self::trustedCookieHash();
        if ($hash === null) {
            return false;
        }
        $statement = $this->db->prepare(
            'SELECT id, token_hash FROM admin_trusted_devices
             WHERE account_id = ? AND expires_at > NOW()
               AND (token_hash = ? OR (previous_token_hash = ? AND previous_valid_until > NOW()))'
        );
        $statement->execute([$accountId, $hash, $hash]);
        $device = $statement->fetch(PDO::FETCH_ASSOC);
        if (!$device) {
            return false;
        }
        $token = bin2hex(random_bytes(32));
        $expires = time() + self::TRUSTED_SECONDS;
        $this->db->prepare(
            'UPDATE admin_trusted_devices
             SET previous_token_hash = token_hash,
                 previous_valid_until = DATE_ADD(NOW(), INTERVAL ? SECOND),
                 token_hash = ?, last_used_at = NOW(), expires_at = ?
             WHERE id = ?'
        )->execute([
            self::TRUSTED_ROTATION_GRACE_SECONDS,
            hash('sha256', $token),
            gmdate('Y-m-d H:i:s', $expires),
            $device['id'],
        ]);
        self::setTrustedCookie($token, $expires);
        return true;
    }

    private function addTrustedDevice(string $accountId, string $userAgent): void
    {
        // Replace any existing record for this browser so re-trusting does
        // not accumulate duplicate rows for the same cookie.
        $existingHash = self::trustedCookieHash();
        if ($existingHash !== null) {
            $this->db->prepare(
                'DELETE FROM admin_trusted_devices
                 WHERE account_id = ? AND (token_hash = ? OR previous_token_hash = ?)'
            )->execute([$accountId, $existingHash, $existingHash]);
        }
        $token = bin2hex(random_bytes(32));
        $expires = time() + self::TRUSTED_SECONDS;
        $this->db->prepare(
            'INSERT INTO admin_trusted_devices (account_id, token_hash, label, expires_at) VALUES (?, ?, ?, ?)'
        )->execute([$accountId, hash('sha256', $token), self::deviceLabel($userAgent), gmdate('Y-m-d H:i:s', $expires)]);
        self::setTrustedCookie($token, $expires);
        audit($this->db, 'auth.mfa.trusted_device_added', $accountId);
    }

    private static function trustedCookieHash(): ?string
    {
        $token = $_COOKIE[self::TRUSTED_COOKIE] ?? null;
        return is_string($token) && preg_match('/^[a-f0-9]{64}$/D', $token) === 1
            ? hash('sha256', $token) : null;
    }

    private static function setTrustedCookie(string $token, int $expires): void
    {
        setcookie(self::TRUSTED_COOKIE, $token, [
            'expires' => $expires,
            'path' => '/',
            'secure' => true,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        $_COOKIE[self::TRUSTED_COOKIE] = $token;
    }

    private static function clearTrustedCookie(): void
    {
        if (!isset($_COOKIE[self::TRUSTED_COOKIE])) {
            return;
        }
        setcookie(self::TRUSTED_COOKIE, '', [
            'expires' => time() - 3600,
            'path' => '/',
            'secure' => true,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        unset($_COOKIE[self::TRUSTED_COOKIE]);
    }

    /** Short human label like "Chrome on Windows" from the user agent. */
    private static function deviceLabel(string $userAgent): string
    {
        $browser = match (true) {
            str_contains($userAgent, 'Edg/') => 'Edge',
            str_contains($userAgent, 'OPR/') => 'Opera',
            str_contains($userAgent, 'Firefox/') => 'Firefox',
            str_contains($userAgent, 'Chrome/') => 'Chrome',
            str_contains($userAgent, 'Safari/') => 'Safari',
            default => 'Unknown browser',
        };
        $os = match (true) {
            str_contains($userAgent, 'Windows') => 'Windows',
            str_contains($userAgent, 'iPhone') => 'iPhone',
            str_contains($userAgent, 'iPad') => 'iPad',
            str_contains($userAgent, 'Android') => 'Android',
            str_contains($userAgent, 'Mac OS') => 'Mac',
            str_contains($userAgent, 'Linux') => 'Linux',
            default => null,
        };
        return $os === null ? $browser : $browser . ' on ' . $os;
    }

    private function recoveryCodeMatches(string $accountId, mixed $code): bool
    {
        $normalized = Totp::normalizeRecoveryCode($code);
        if ($normalized === null) {
            return false;
        }
        $statement = $this->db->prepare(
            'SELECT COUNT(*) FROM admin_recovery_codes WHERE account_id = ? AND code_hash = ? AND used_at IS NULL'
        );
        $statement->execute([$accountId, hash('sha256', $normalized)]);
        return (int) $statement->fetchColumn() > 0;
    }

    private function consumeRecoveryCode(string $accountId, mixed $code): bool
    {
        $normalized = Totp::normalizeRecoveryCode($code);
        if ($normalized === null) {
            return false;
        }
        $statement = $this->db->prepare(
            'UPDATE admin_recovery_codes SET used_at = CURRENT_TIMESTAMP
             WHERE account_id = ? AND code_hash = ? AND used_at IS NULL'
        );
        $statement->execute([$accountId, hash('sha256', $normalized)]);
        return $statement->rowCount() === 1;
    }

    private function establishSession(string $accountId, int $version, string $role): void
    {
        $_SESSION['account'] = $accountId;
        $_SESSION['version'] = $version;
        $_SESSION['role_at_login'] = $role;
        $_SESSION['last_seen'] = $_SESSION['signed_in'] = time();
    }

    private function refreshOwnSessionVersion(string $accountId): void
    {
        if (($_SESSION['account'] ?? null) !== $accountId) {
            return;
        }
        $statement = $this->db->prepare('SELECT session_version FROM admin_accounts WHERE id = ?');
        $statement->execute([$accountId]);
        $_SESSION['version'] = (int) $statement->fetchColumn();
    }

    public function logout(): void
    {
        $actor = $_SESSION['account'] ?? null;
        $this->clearIdentity();
        if ($actor !== null) {
            audit($this->db, 'auth.logout', $actor);
        }
    }

    private function clearIdentity(): void
    {
        $_SESSION = [];
        if (!session_regenerate_id(true)) {
            throw new RuntimeException('Session regeneration failed.');
        }
    }

    private function consumeAttempts(?string $email, string $ip): bool
    {
        $scopes = ['ip:' . $ip => 30];
        if ($email !== null) {
            $scopes['email:' . $email] = 10;
        }
        return $this->consumeLimits($scopes);
    }

    public function acceptsExpensiveRequest(string $operation, string $actor): bool
    {
        return $this->consumeLimits([$operation . ':' . $actor => 30]);
    }

    private function consumeLimits(array $scopes): bool
    {
        $now = time();
        $cutoff = $now - self::RATE_WINDOW;
        $this->db->beginTransaction();
        try {
            $upsert = $this->db->prepare(
                'INSERT INTO login_limits (scope_key, window_started, attempts) VALUES (?, ?, 1)
                 ON DUPLICATE KEY UPDATE attempts = IF(window_started <= ?, 1, LEAST(attempts + 1, 31)),
                 window_started = IF(window_started <= ?, ?, window_started)'
            );
            $query = $this->db->prepare('SELECT attempts FROM login_limits WHERE scope_key = ?');
            $allowed = true;
            foreach ($scopes as $scope => $limit) {
                $key = hash('sha256', $scope);
                $upsert->execute([$key, $now, $cutoff, $cutoff, $now]);
                $query->execute([$key]);
                $allowed = (int) $query->fetchColumn() <= $limit && $allowed;
            }
            $this->db->commit();
            return $allowed;
        } catch (Throwable $error) {
            $this->db->rollBack();
            throw $error;
        }
    }
}
