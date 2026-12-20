<?php
declare(strict_types=1);

final class StagingDeployment
{
    public const PRIVATE_PATH = '/home/aakashsh/domains/staging.aakashshakya.com.np/gym-private';
    public const DOCROOT_PATH = '/home/aakashsh/domains/staging.aakashshakya.com.np/public_html';
    private const STAGING_DATABASE = 'aakashsh_gym_staging';
    private const STAGING_DSN = 'mysql:host=localhost;dbname=aakashsh_gym_staging;charset=utf8mb4';
    private const MAX_ARCHIVE_BYTES = 67108864;
    private const MAX_EXTRACTED_BYTES = 134217728;
    private const MAX_ZIP_ENTRIES = 10000;

    private string $private;
    private string $web;
    private string $updates;
    private bool $testOverrides;

    public function __construct(
        ?string $private = null,
        ?string $web = null,
        private mixed $backupOverride = null,
        private mixed $migrationOverride = null,
    ) {
        $this->testOverrides = $private !== null || $web !== null || $backupOverride !== null || $migrationOverride !== null;
        if ($this->testOverrides && (PHP_SAPI !== 'cli' || getenv('GYM_DEPLOYMENT_TEST') !== '1')) {
            throw new RuntimeException('Deployment path overrides are available only in the isolated CLI fixture.');
        }
        $private = $private ?? self::PRIVATE_PATH;
        $web = $web ?? self::DOCROOT_PATH;
        self::assertStagingTarget($private, $web, !$this->testOverrides);
        $this->private = realpath($private) ?: throw new RuntimeException('Staging private path is unavailable.');
        $this->web = realpath($web) ?: throw new RuntimeException('Staging document root is unavailable.');
        $this->updates = DeploymentGate::updatesDirectory($this->private);
    }

    public static function assertStagingTarget(string $private, string $web, bool $production = true): void
    {
        if ($production && ($private !== self::PRIVATE_PATH || $web !== self::DOCROOT_PATH)) {
            throw new RuntimeException('Deployment target is not the fixed staging site.');
        }
        if (basename($private) !== 'gym-private' || basename($web) !== 'public_html'
            || dirname($private) !== dirname($web)
            || preg_match('~/(?:domains/)?aakashshakya\.com\.np/public_html$~i', str_replace('\\', '/', $web))) {
            throw new RuntimeException('Deployment target paths are invalid.');
        }
        if ($production && (realpath($private) !== self::PRIVATE_PATH || realpath($web) !== self::DOCROOT_PATH)) {
            throw new RuntimeException('Resolved deployment paths do not match staging.');
        }
    }

    public static function assertStagingDatabaseDsn(mixed $dsn): void
    {
        if (!is_string($dsn) || !hash_equals(self::STAGING_DSN, $dsn)) {
            throw new RuntimeException('Database DSN must exactly match the fixed local staging target.');
        }
    }

    private static function assertConnectedStagingDatabase(PDO $db): void
    {
        if ($db->query('SELECT DATABASE()')->fetchColumn() !== self::STAGING_DATABASE) {
            throw new RuntimeException('Database connection is not the fixed staging database.');
        }
    }

    public function handle(string $rawBody, array $headers): array
    {
        $trackFailure = false;
        try {
            if (function_exists('set_time_limit')) @set_time_limit(0);
            $key = getenv('GYM_DEPLOY_HMAC_KEY') ?: '';
            $requestId = $headers['request-id'] ?? '';
            $timestamp = $headers['timestamp'] ?? '';
            $signature = $headers['signature'] ?? '';
            if (!DeploymentAuthenticator::verifyAndConsume($timestamp, $requestId, $signature, $rawBody, $key,
                $this->updates . '/nonces', time(), 'POST', '/api/deploy')) {
                return [401, ['error' => 'Deployment authentication failed.']];
            }
            if (strlen($rawBody) > 8192) return [413, ['error' => 'Deployment request is too large.']];
            $request = json_decode($rawBody, true, 16, JSON_THROW_ON_ERROR);
            if (!is_array($request) || array_is_list($request) || !is_string($request['action'] ?? null)) {
                return [422, ['error' => 'Invalid deployment request.']];
            }
            if (!is_string($request['revision'] ?? null) || !preg_match('/^[a-f0-9]{40}$/D', $request['revision'])) {
                return [422, ['error' => 'A full Git revision is required.']];
            }
            $this->acquireDeploymentLock();
            $applicationLock = null;
            try {
                if ($request['action'] !== 'prepare') {
                    $state = $this->state();
                    if (!is_array($state) || !is_string($state['revision'] ?? null)
                        || !hash_equals($state['revision'], $request['revision'])) {
                        throw new RuntimeException('Request revision does not match the prepared staging release.');
                    }
                }
                $this->recoverFailedPhase($request['action']);
                if ($request['action'] === 'hold') $this->beginDrain();
                $applicationLock = DeploymentGate::exclusive($this->private);
                $trackFailure = true;
                $result = $this->dispatch($request);
                return [200, ['ok' => true, 'state' => $result]];
            } finally {
                if (is_resource($applicationLock)) {
                    flock($applicationLock, LOCK_UN);
                    fclose($applicationLock);
                }
                $this->releaseDeploymentLock();
            }
        } catch (Throwable $error) {
            if ($trackFailure) $this->markFailed($error, is_array($request ?? null) ? ($request['action'] ?? '') : '');
            error_log('Staging deployment failed: ' . $error::class);
            return [409, ['error' => 'Deployment stopped. Maintenance remains enabled when activation has started.']];
        }
    }

    private mixed $deploymentLock = null;

    private function acquireDeploymentLock(): void
    {
        $path = $this->updates . '/deployment.lock';
        if (is_link($path)) throw new RuntimeException('Deployment lock is unsafe.');
        $lock = fopen($path, 'c');
        if (!is_resource($lock) || !flock($lock, LOCK_EX | LOCK_NB)) {
            if (is_resource($lock)) fclose($lock);
            throw new RuntimeException('Another staging deployment is running.');
        }
        $this->deploymentLock = $lock;
    }

    private function releaseDeploymentLock(): void
    {
        if (is_resource($this->deploymentLock)) {
            flock($this->deploymentLock, LOCK_UN);
            fclose($this->deploymentLock);
        }
        $this->deploymentLock = null;
    }

    private function dispatch(array $request): string
    {
        $action = $request['action'];
        $allowed = match ($action) {
            'prepare' => ['action', 'archive', 'sha256', 'revision', 'sourceRevision'],
            'hold', 'backup', 'migrate', 'activate', 'health', 'open' => ['action', 'revision'],
            default => throw new RuntimeException('Unknown deployment action.'),
        };
        if (array_diff(array_keys($request), $allowed) !== []) throw new RuntimeException('Unexpected deployment request field.');
        return match ($action) {
            'prepare' => $this->prepare($request),
            'hold' => $this->hold(),
            'backup' => $this->backup(),
            'migrate' => $this->migrate(),
            'activate' => $this->activate(),
            'health' => $this->health(),
            'open' => $this->open(),
        };
    }

    private function recoverFailedPhase(mixed $action): void
    {
        $state = $this->state();
        if (($state['stage'] ?? null) !== 'failed') return;
        if (($state['failedAction'] ?? null) !== $action || !is_string($state['failedFromStage'] ?? null)) {
            throw new RuntimeException('Only the failed deployment phase may be retried.');
        }
        $state['stage'] = $state['failedFromStage'];
        unset($state['failedAction'], $state['failedFromStage'], $state['failureClass'], $state['failedAt']);
        $this->saveState($state);
    }

    private function beginDrain(): void
    {
        $state = $this->state();
        if (!is_array($state) || !in_array($state['stage'] ?? '', ['prepared', 'draining', 'holding', 'held'], true)) {
            throw new RuntimeException('Deployment action is out of order.');
        }
        $pending = $this->updates . '/maintenance-pending';
        if (!file_exists($pending) && !is_link($pending)) {
            $handle = fopen($pending, 'x');
            if (!is_resource($handle)) throw new RuntimeException('Could not block new application writes.');
            fwrite($handle, $state['workspace'] . "\n");
            fclose($handle);
            chmod($pending, 0600);
        } elseif (is_link($pending) || file_get_contents($pending) !== $state['workspace'] . "\n") {
            throw new RuntimeException('Pending maintenance marker does not match this release.');
        }
        if (($state['stage'] ?? '') === 'prepared') {
            $state['stage'] = 'draining';
            $this->saveState($state);
        }
    }

    private function state(): ?array
    {
        $path = $this->updates . '/deployment.json';
        if (!is_file($path) || is_link($path)) return null;
        $state = json_decode((string) file_get_contents($path), true);
        return is_array($state) ? $state : null;
    }

    private function saveState(array $state): void
    {
        $path = $this->updates . '/deployment.json';
        $temporary = $path . '.tmp-' . bin2hex(random_bytes(8));
        $contents = json_encode($state, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES) . "\n";
        if (file_put_contents($temporary, $contents, LOCK_EX) !== strlen($contents)
            || !chmod($temporary, 0600) || !rename($temporary, $path)) {
            if (is_file($temporary)) unlink($temporary);
            throw new RuntimeException('Could not persist deployment state.');
        }
    }

    private function prepare(array $request): string
    {
        $archive = $request['archive'] ?? null;
        $digest = $request['sha256'] ?? null;
        $revision = $request['revision'] ?? null;
        $sourceRevision = $request['sourceRevision'] ?? null;
        if (!is_string($archive) || !preg_match('/^aa-health-club-update-[a-zA-Z0-9]+-cpanel\.zip$/D', $archive)
            || !is_string($digest) || !preg_match('/^[a-f0-9]{64}$/D', $digest)
            || !is_string($revision) || !preg_match('/^[a-f0-9]{40}$/D', $revision)
            || !is_string($sourceRevision) || !preg_match('/^[a-f0-9]{40}$/D', $sourceRevision)) {
            throw new RuntimeException('Release name, digest, or revision is invalid.');
        }
        $current = $this->state();
        if (is_array($current) && ($current['stage'] ?? '') === 'prepared'
            && is_string($current['revision'] ?? null) && hash_equals($current['revision'], $revision)) {
            $workspace = $this->workspace($current);
            $payload = $workspace . '/payload.zip';
            if (!is_dir($workspace) || is_link($workspace) || is_link($payload) || !is_file($payload)
                || !is_string($current['sha256'] ?? null) || hash_file('sha256', $payload) !== $current['sha256']) {
                throw new RuntimeException('Prepared release workspace failed integrity verification.');
            }
            return 'prepared';
        }
        if ($sourceRevision !== $revision) {
            throw new RuntimeException('A new prepared release must match its checked-out Git revision.');
        }
        if ($current !== null && ($current['stage'] ?? '') !== 'complete') {
            throw new RuntimeException('A prior deployment needs recovery before another can start.');
        }
        foreach (['maintenance', 'maintenance-pending', 'incomplete'] as $marker) {
            if (file_exists($this->updates . '/' . $marker) || is_link($this->updates . '/' . $marker)) throw new RuntimeException('A prior deployment marker needs recovery.');
        }
        $inbox = $this->private . '/inbox';
        if (is_link($inbox) || !is_dir($inbox)) throw new RuntimeException('Staging release inbox is unavailable.');
        $zip = $inbox . '/' . $archive;
        $checksumFile = $zip . '.sha256';
        if (is_link($zip) || is_link($checksumFile) || !is_file($zip) || !is_file($checksumFile)) {
            throw new RuntimeException('Staged package or checksum is missing.');
        }
        $realZip = realpath($zip);
        if ($realZip === false || dirname($realZip) !== realpath($inbox)) throw new RuntimeException('Staged package path is invalid.');
        $size = filesize($realZip);
        $checksumContents = file_get_contents($checksumFile);
        if ($size === false || $size < 1 || $size > self::MAX_ARCHIVE_BYTES
            || !is_string($checksumContents)
            || !preg_match('/^([a-f0-9]{64})  ' . preg_quote($archive, '/') . "\n?$/D", $checksumContents, $match)
            || !hash_equals($digest, $match[1]) || !hash_equals($digest, (string) hash_file('sha256', $realZip))) {
            throw new RuntimeException('Package checksum verification failed.');
        }
        $workspaceName = 'release-' . bin2hex(random_bytes(12));
        $workspace = $this->updates . '/' . $workspaceName;
        if (!mkdir($workspace, 0700)) throw new RuntimeException('Could not create private release workspace.');
        try {
            if (!mkdir($workspace . '/previous', 0700)) throw new RuntimeException('Could not create private release workspace.');
            $stableZip = $workspace . '/payload.zip';
            $source = fopen($realZip, 'rb');
            $target = fopen($stableZip, 'xb');
            if (!is_resource($source) || !is_resource($target)) throw new RuntimeException('Could not copy the staged package privately.');
            $copied = stream_copy_to_stream($source, $target, self::MAX_ARCHIVE_BYTES + 1);
            fclose($source);
            fclose($target);
            if ($copied === false || $copied > self::MAX_ARCHIVE_BYTES || hash_file('sha256', $stableZip) !== $digest) {
                throw new RuntimeException('Private package copy failed checksum verification.');
            }
            self::extractUpdate($stableZip, $digest, $workspace);
            $candidate = $workspace . '/gym-private/backend';
            foreach (['DeploymentGate.php', 'DeploymentAuthenticator.php', 'StagingDeployment.php', 'DeploymentRequestRouter.php'] as $required) {
                $infrastructure = $workspace . '/gym-private/deployment/' . $required;
                $installedInfrastructure = $this->private . '/deployment/' . $required;
                if (!is_file($infrastructure) || is_link($infrastructure)
                    || !is_file($installedInfrastructure) || is_link($installedInfrastructure)
                    || !hash_equals((string) hash_file('sha256', $installedInfrastructure), (string) hash_file('sha256', $infrastructure))) {
                    throw new RuntimeException('Package deployment infrastructure is missing or differs from the installed bootstrap.');
                }
            }
            foreach (['vendor/autoload.php', 'src/database.php', 'src/GymSchema.php', 'src/MigrationRunner.php', 'bin/migrate.php', 'public/index.php'] as $required) {
                if (!is_file($candidate . '/' . $required) || is_link($candidate . '/' . $required)) throw new RuntimeException('Package is missing a required backend file.');
            }
            $old = self::schemaFiles($this->private . '/backend');
            $next = self::schemaFiles($candidate);
            if (array_slice($next, 0, count($old), true) !== $old) throw new RuntimeException('Release modifies an existing migration.');
            $changesSchema = $old !== $next;
            $public = $workspace . '/public_html';
            foreach (['assets', 'index.html', 'api/index.php', 'vite.svg', 'members-import-template.csv'] as $required) {
                if (!file_exists($public . '/' . $required)) throw new RuntimeException('Package is missing a required public file.');
            }
            $this->saveState(['stage' => 'prepared', 'workspace' => $workspaceName, 'archive' => $archive,
                'sha256' => $digest, 'revision' => $revision, 'schemaChanges' => $changesSchema, 'createdAt' => gmdate(DATE_ATOM)]);
            return 'prepared';
        } catch (Throwable $error) {
            self::removeTree($workspace);
            throw $error;
        }
    }

    public static function extractUpdate(string $archive, string $digest, string $target): void
    {
        if (!preg_match('/^[a-f0-9]{64}$/D', $digest) || hash_file('sha256', $archive) !== $digest) {
            throw new RuntimeException('Package checksum verification failed.');
        }
        $zip = new ZipArchive();
        if ($zip->open($archive, ZipArchive::RDONLY) !== true) throw new RuntimeException('Update ZIP is invalid.');
        try {
            if ($zip->numFiles < 1 || $zip->numFiles > self::MAX_ZIP_ENTRIES) throw new RuntimeException('ZIP entry count is invalid.');
            $seen = [];
            $total = 0;
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $entry = $zip->statIndex($i);
                if (!is_array($entry)) throw new RuntimeException('ZIP directory is invalid.');
                $name = $entry['name'];
                $directory = str_ends_with($name, '/');
                $path = rtrim($name, '/');
                if (!preg_match('~^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*$~D', $path)
                    || preg_match('~(?:^|/)\.{1,2}(?:/|$)~', $path)
                    || isset($seen[strtolower($path)])) throw new RuntimeException('Unsafe or duplicate ZIP path.');
                $seen[strtolower($path)] = true;
                if (!$zip->getExternalAttributesIndex($i, $system, $attributes)
                    || ($system === ZipArchive::OPSYS_UNIX
                        && !in_array(($attributes >> 16) & 0170000, [0, $directory ? 0040000 : 0100000], true))) {
                    throw new RuntimeException('Links and special files are not allowed in an update.');
                }
                if ($directory) continue;
                $public = preg_match('~^public_html/(?:index\.html|api/index\.php|vite\.svg|members-import-template\.csv|assets/[\w.-]+-[\w-]{8}\.(?:js|css|jpg|jpeg|png|webp|svg|woff2))$~iD', $path) === 1;
                $backend = (preg_match('~^gym-private/backend/(?:composer\.(?:json|lock)|(?:src|bin)/[\w.-]+|public/index\.php|database/migrations/\d{3}_[\w-]+\.sql|vendor/.+)$~D', $path)
                        && !preg_match('~(?:^|/)\.(?:env(?:\.|$)|git(?:/|$))|(?:^|/)(?:config|migration)\.php$~i', $path))
                    || preg_match('~^gym-private/deployment/(?:DeploymentGate|DeploymentAuthenticator|StagingDeployment|DeploymentRequestRouter)\.php$~D', $path) === 1;
                $total += (int) $entry['size'];
                if ((!$public && !$backend) || $total > self::MAX_EXTRACTED_BYTES || $entry['size'] < 0) {
                    throw new RuntimeException('Unexpected file or expanded ZIP size.');
                }
                $destination = $target . '/' . $path;
                $parent = dirname($destination);
                if (!is_dir($parent) && !mkdir($parent, 0700, true)) throw new RuntimeException('Could not create extraction directory.');
                $input = $zip->getStream($name);
                $output = fopen($destination, 'xb');
                if (!is_resource($input) || !is_resource($output)) throw new RuntimeException('Could not extract update file.');
                $written = stream_copy_to_stream($input, $output, (int) $entry['size'] + 1);
                fclose($input);
                fclose($output);
                if ($written !== $entry['size'] || !chmod($destination, $public ? 0644 : 0600)) throw new RuntimeException('Extracted file size or permissions are invalid.');
            }
        } finally {
            $zip->close();
        }
    }

    private static function schemaFiles(string $backend): array
    {
        $files = [];
        foreach (glob($backend . '/database/migrations/*.sql') ?: [] as $path) {
            $sql = file_get_contents($path);
            if (!is_string($sql)) throw new RuntimeException('Could not read release migrations.');
            $files[basename($path)] = hash('sha256', str_replace("\r\n", "\n", $sql));
        }
        ksort($files);
        if ($files === []) throw new RuntimeException('Release contains no migrations.');
        return $files;
    }

    private static function removeTree(string $directory): void
    {
        if (is_link($directory) || is_file($directory)) {
            unlink($directory);
            return;
        }
        if (!is_dir($directory)) return;
        foreach (new FilesystemIterator($directory, FilesystemIterator::SKIP_DOTS) as $entry) {
            self::removeTree($entry->getPathname());
        }
        rmdir($directory);
    }

    private function requireStage(string $stage): array
    {
        $state = $this->state();
        if (!is_array($state) || ($state['stage'] ?? null) !== $stage) throw new RuntimeException('Deployment action is out of order.');
        $workspace = $this->workspace($state);
        if (!is_dir($workspace) || is_link($workspace)) throw new RuntimeException('Private release workspace is unavailable.');
        return $state;
    }

    private function workspace(array $state): string
    {
        $name = $state['workspace'] ?? '';
        if (!is_string($name) || !preg_match('/^release-[a-f0-9]{24}$/D', $name)) throw new RuntimeException('Deployment state is invalid.');
        return $this->updates . '/' . $name;
    }

    private function candidateBackend(array $state): string
    {
        $workspace = $this->workspace($state);
        $updates = realpath($this->updates);
        $realWorkspace = realpath($workspace);
        $realPrivateRoot = realpath($workspace . '/gym-private');
        foreach ([$workspace, $workspace . '/gym-private', $workspace . '/gym-private/backend',
            $workspace . '/gym-private/backend/src', $workspace . '/gym-private/backend/database',
            $workspace . '/gym-private/backend/database/migrations'] as $directory) {
            if (is_link($directory)) throw new RuntimeException('Candidate release path contains a symlink.');
        }
        $candidate = $workspace . '/gym-private/backend';
        $realCandidate = realpath($candidate);
        if ($updates === false || $realWorkspace === false || is_link($workspace)
            || dirname($realWorkspace) !== $updates || $realPrivateRoot === false
            || dirname($realPrivateRoot) !== $realWorkspace || $realCandidate === false || is_link($candidate)
            || dirname($realCandidate) !== $realPrivateRoot || !is_dir($realCandidate)) {
            throw new RuntimeException('Candidate release workspace is unsafe or unavailable.');
        }
        foreach (['src/MigrationRunner.php', 'src/GymSchema.php', 'database/migrations'] as $relative) {
            $path = $candidate . '/' . $relative;
            if (!file_exists($path) || is_link($path)) throw new RuntimeException('Candidate migration path is unavailable.');
            $real = realpath($path);
            if ($real === false || !str_starts_with($real, $realCandidate . DIRECTORY_SEPARATOR)) {
                throw new RuntimeException('Candidate migration path escapes the release workspace.');
            }
        }
        return $realCandidate;
    }

    private function activatedBackend(): string
    {
        $expected = $this->private . '/backend';
        $private = realpath($this->private);
        $backend = realpath($expected);
        foreach ([$expected, $expected . '/src', $expected . '/database', $expected . '/database/migrations'] as $path) {
            if (is_link($path)) throw new RuntimeException('Activated application path contains a symlink.');
        }
        $normalize = static fn (string $path): string => rtrim(str_replace('\\', '/', $path), '/');
        $expectedCanonical = $normalize($expected);
        $backendCanonical = $backend === false ? '' : $normalize($backend);
        $privateCanonical = $private === false ? '' : $normalize($private);
        $parentCanonical = $backend === false ? '' : $normalize(dirname($backend));
        if (DIRECTORY_SEPARATOR === '\\') {
            $expectedCanonical = strtolower($expectedCanonical);
            $backendCanonical = strtolower($backendCanonical);
            $privateCanonical = strtolower($privateCanonical);
            $parentCanonical = strtolower($parentCanonical);
        }
        if ($private === false || $backend === false || $backendCanonical !== $expectedCanonical
            || $parentCanonical !== $privateCanonical || !is_dir($backend)) {
            throw new RuntimeException('Activated application backend is unsafe or unavailable.');
        }
        foreach (['src/MigrationRunner.php', 'src/GymSchema.php', 'database/migrations'] as $relative) {
            $path = $backend . '/' . $relative;
            if (!file_exists($path) || is_link($path)) throw new RuntimeException('Activated migration path is unavailable.');
            $real = realpath($path);
            if ($real === false || !str_starts_with($real, $backend . DIRECTORY_SEPARATOR)) {
                throw new RuntimeException('Activated migration path escapes the application backend.');
            }
        }
        return $backend;
    }

    private function loadCandidateMigrationRunner(string $backend): void
    {
        $runner = $backend . '/src/MigrationRunner.php';
        if (class_exists(MigrationRunner::class, false)) {
            $loadedFrom = (new ReflectionClass(MigrationRunner::class))->getFileName();
            if (!is_string($loadedFrom) || realpath($loadedFrom) !== realpath($runner)) {
                throw new RuntimeException('A non-candidate migration runner is already loaded.');
            }
            return;
        }
        require $runner;
        $loadedFrom = (new ReflectionClass(MigrationRunner::class))->getFileName();
        if (!is_string($loadedFrom) || realpath($loadedFrom) !== realpath($runner)) {
            throw new RuntimeException('Candidate migration runner could not be verified.');
        }
    }

    private function hold(): string
    {
        $state = $this->state();
        if (!is_array($state) || !in_array($state['stage'] ?? '', ['prepared', 'draining', 'holding', 'held'], true)) {
            throw new RuntimeException('Deployment action is out of order.');
        }
        $workspace = $this->workspace($state);
        if (!is_dir($workspace) || is_link($workspace)) throw new RuntimeException('Private release workspace is unavailable.');
        $rules = $this->web . '/.htaccess';
        if (!is_file($rules) || is_link($rules)) throw new RuntimeException('Staging rewrite rules are unavailable.');
        $contents = file_get_contents($rules);
        $original = $this->updates . '/' . $state['workspace'] . '/original.htaccess';
        if (is_link($original)) throw new RuntimeException('Saved rewrite rules are unsafe.');
        if (is_file($original)) $contents = file_get_contents($original);
        if (!is_string($contents)) throw new RuntimeException('Staging rewrite rules cannot be safely held.');
        if (!is_file($original) && (file_put_contents($original, $contents, LOCK_EX) !== strlen($contents) || !chmod($original, 0600))) {
            throw new RuntimeException('Could not preserve original rewrite rules.');
        }
        $state['stage'] = 'holding';
        $state['rulesMode'] = fileperms($rules) & 0777;
        $this->saveState($state);
        $marker = $this->updates . '/maintenance';
        if (!file_exists($marker) && !is_link($marker)) {
            $markerFile = fopen($marker, 'x');
            if (!is_resource($markerFile)) throw new RuntimeException('Could not enable maintenance marker.');
            fwrite($markerFile, $state['workspace'] . "\n");
            fclose($markerFile);
            chmod($marker, 0600);
        } elseif (is_link($marker) || file_get_contents($marker) !== $state['workspace'] . "\n") {
            throw new RuntimeException('Maintenance marker does not match this release.');
        }
        $gate = "# Gym staging deployment maintenance\nRewriteEngine On\nErrorDocument 503 default\n"
            . "RewriteCond %{REQUEST_URI} ^/$\n"
            . "RewriteCond %{HTTP:X-Gym-Deploy-Health} ^1$\n"
            . "RewriteRule ^$ api/index.php?__deploy_health=home [END,QSA]\n"
            . "RewriteCond %{REQUEST_URI} !^/api/(?:deploy|auth/session|members)/?$\n"
            . "RewriteRule ^(?!\\.well-known/(?:acme-challenge|pki-validation)/) - [R=503,L]\n";
        self::atomicWrite($rules, $gate . $contents, $state['rulesMode']);
        $state['stage'] = 'held';
        $this->saveState($state);
        $pending = $this->updates . '/maintenance-pending';
        if ((file_exists($pending) || is_link($pending)) && !unlink($pending)) throw new RuntimeException('Could not complete application drain.');
        return 'held';
    }

    private function backup(): string
    {
        $existing = $this->state();
        if (is_array($existing) && ($existing['stage'] ?? '') === 'backed_up') {
            $this->verifyBackup($existing);
            return 'backed_up';
        }
        $state = $this->requireStage('held');
        if ($this->backupOverride !== null) {
            $backupPath = ($this->backupOverride)($this->private);
            $verified = ['createdAt' => gmdate(DATE_ATOM)];
        } else {
            require_once $this->private . '/backend/src/database.php';
            require_once $this->private . '/backend/src/GymSchema.php';
            require_once $this->private . '/backend/src/GymBackup.php';
            $password = getenv('GYM_BACKUP_PASSWORD') ?: '';
            self::assertStagingDatabaseDsn(getenv('GYM_DB_DSN') ?: null);
            $db = database();
            self::assertConnectedStagingDatabase($db);
            $backup = new GymBackup($db, $password);
            $backupPath = $backup->create();
            $verified = $backup->check($backupPath);
        }
        $real = realpath((string) $backupPath);
        $directory = realpath(getenv('GYM_BACKUP_DIR') ?: '');
        $expectedDirectory = realpath($this->private . '/backups');
        if ($real === false || $directory === false || $expectedDirectory === false || $directory !== $expectedDirectory
            || dirname($real) !== $directory || !is_file($real) || is_link($backupPath)
            || !preg_match('/^gym-[0-9]{8}-[0-9]{6}-[0-9a-f]{16}\.zip$/D', basename($real))) {
            throw new RuntimeException('Verified backup is outside the configured private backup directory.');
        }
        $backupDigest = hash_file('sha256', $real);
        if (!is_string($backupDigest) || !preg_match('/^[a-f0-9]{64}$/D', $backupDigest)) {
            throw new RuntimeException('Verified backup digest could not be recorded.');
        }
        $state['backup'] = basename($real);
        $state['backupSha256'] = $backupDigest;
        $state['backupCreatedAt'] = $verified['createdAt'] ?? null;
        $state['stage'] = 'backed_up';
        $this->saveState($state);
        return 'backed_up';
    }

    private function migrate(): string
    {
        $existing = $this->state();
        if (is_array($existing) && ($existing['stage'] ?? '') === 'migrated') {
            $this->verifyBackup($existing);
            return 'migrated';
        }
        $state = $this->requireStage('backed_up');
        $this->verifyBackup($state);
        if ($this->migrationOverride !== null) {
            ($this->migrationOverride)($this->private, $this->candidateBackend($state), 'apply');
        } else {
            $candidate = $this->candidateBackend($state);
            $this->loadCandidateMigrationRunner($candidate);
            require_once $this->private . '/backend/src/database.php';
            $runtime = require $this->private . '/config.php';
            $configPath = $this->private . '/migration.php';
            if (!is_file($configPath)) throw new RuntimeException('Private migration configuration is missing.');
            $operator = require $configPath;
            foreach ([$runtime, $operator] as $config) {
                if (!is_array($config)) throw new RuntimeException('Database configuration is invalid.');
                self::assertStagingDatabaseDsn($config['GYM_DB_DSN'] ?? null);
            }
            if (!is_string($runtime['GYM_DB_USER'] ?? null) || !is_string($operator['GYM_DB_USER'] ?? null)
                || $runtime['GYM_DB_USER'] === '' || $operator['GYM_DB_USER'] === ''
                || strcasecmp($runtime['GYM_DB_USER'], 'root') === 0 || strcasecmp($operator['GYM_DB_USER'], 'root') === 0
                || $runtime['GYM_DB_DSN'] !== $operator['GYM_DB_DSN'] || $runtime['GYM_DB_USER'] === $operator['GYM_DB_USER']) {
                throw new RuntimeException('Runtime and migration database users must be separate.');
            }
            $db = database($configPath);
            self::assertConnectedStagingDatabase($db);
            $tables = MigrationRunner::tablesFromFile($candidate . '/src/GymSchema.php');
            $migration = new MigrationRunner($db, $tables);
            $migration->run($candidate, 'apply');
        }
        $state['stage'] = 'migrated';
        $this->saveState($state);
        return 'migrated';
    }

    private function activate(): string
    {
        $state = $this->state();
        if (!is_array($state) || !in_array($state['stage'] ?? '', ['migrated', 'activating', 'activated'], true)) {
            throw new RuntimeException('Deployment action is out of order.');
        }
        if (($state['stage'] ?? '') === 'activated') {
            if (file_exists($this->updates . '/incomplete') || is_link($this->updates . '/incomplete')) {
                throw new RuntimeException('Activated release still has an incomplete marker.');
            }
            foreach ([
                $this->private . '/backend', $this->web . '/assets', $this->web . '/index.html',
                $this->web . '/api/index.php', $this->web . '/vite.svg', $this->web . '/members-import-template.csv',
            ] as $path) {
                if (!file_exists($path) || is_link($path)) throw new RuntimeException('Activated release files are unavailable.');
            }
            return 'activated';
        }
        $workspace = $this->workspace($state);
        $previous = $workspace . '/previous';
        $live = [
            'backend' => $this->private . '/backend',
            'assets' => $this->web . '/assets',
            'index.html' => $this->web . '/index.html',
            'api.php' => $this->web . '/api/index.php',
            'vite.svg' => $this->web . '/vite.svg',
            'members.csv' => $this->web . '/members-import-template.csv',
        ];
        $public = $workspace . '/public_html';
        $incoming = [
            'backend' => $workspace . '/gym-private/backend',
            'assets' => $public . '/assets',
            'index.html' => $public . '/index.html',
            'api.php' => $public . '/api/index.php',
            'vite.svg' => $public . '/vite.svg',
            'members.csv' => $public . '/members-import-template.csv',
        ];
        $this->assertSameFilesystem($live, $incoming);
        foreach ($live as $name => $path) {
            if ((!is_dir($path) && !is_file($path)) || is_link($path)
                || (!is_dir($incoming[$name]) && !is_file($incoming[$name])) || is_link($incoming[$name])) {
                throw new RuntimeException('A release path is missing or unsafe.');
            }
        }
        if (!chmod($incoming['assets'], 0755)) throw new RuntimeException('Could not set public asset permissions.');
        $state['stage'] = 'activating';
        $this->saveState($state);
        $incomplete = $this->updates . '/incomplete';
        if (is_link($incomplete)) throw new RuntimeException('Incomplete deployment marker is unsafe.');
        if (is_file($incomplete)) {
            if (file_get_contents($incomplete) !== $state['workspace'] . "\n") throw new RuntimeException('Incomplete deployment marker does not match this release.');
        } else {
            $marker = fopen($incomplete, 'x');
            if (!is_resource($marker)) throw new RuntimeException('Could not write incomplete deployment marker.');
            fwrite($marker, $state['workspace'] . "\n");
            fclose($marker);
            if (!chmod($incomplete, 0600)) throw new RuntimeException('Could not secure incomplete deployment marker.');
        }
        $state['previous'] = $workspace . '/previous';
        $state['codeRollback'] = !$state['schemaChanges'];
        $this->saveState($state);
        foreach ($live as $name => $path) {
            $saved = $previous . '/' . $name;
            if (!file_exists($saved)) {
                if (!file_exists($path) || !rename($path, $saved)) throw new RuntimeException('Could not preserve previous release files.');
            }
            if (file_exists($incoming[$name])) {
                if (file_exists($path)) throw new RuntimeException('Release swap state is ambiguous; manual recovery is required.');
                if (!rename($incoming[$name], $path)) throw new RuntimeException('Release file swap failed; maintenance remains enabled.');
            } elseif (!file_exists($path)) {
                throw new RuntimeException('Release swap is incomplete; manual recovery is required.');
            }
        }
        if ((file_exists($incomplete) || is_link($incomplete)) && !unlink($incomplete)) throw new RuntimeException('Could not clear incomplete marker.');
        $state['stage'] = 'activated';
        $this->saveState($state);
        return 'activated';
    }

    private function health(): string
    {
        $state = $this->state();
        if (!is_array($state) || !in_array($state['stage'] ?? '', ['activated', 'healthchecking', 'healthy'], true)
            || file_exists($this->updates . '/incomplete') || is_link($this->updates . '/incomplete')) {
            throw new RuntimeException('Only a complete file and schema activation can be health checked.');
        }
        $state['stage'] = 'healthchecking';
        $this->saveState($state);
        $backend = $this->activatedBackend();
        foreach ([$this->web . '/index.html', $this->web . '/api/index.php', $this->web . '/assets',
            $backend . '/public/index.php', $backend . '/src/MigrationRunner.php',
            $this->private . '/deployment/DeploymentGate.php', $this->private . '/deployment/DeploymentAuthenticator.php',
            $this->private . '/deployment/DeploymentRequestRouter.php'] as $path) {
            if (!file_exists($path) || is_link($path)) throw new RuntimeException('Required application health path is unavailable.');
        }
        $apiSource = file_get_contents($backend . '/public/index.php');
        if (!is_string($apiSource) || !str_contains($apiSource, "'/api/auth/session' => 'GET'")
            || !str_contains($apiSource, "'/api/members' => 'GET'")) {
            throw new RuntimeException('Critical application API routes are missing.');
        }
        if ($this->migrationOverride !== null) {
            ($this->migrationOverride)($this->private, $backend, 'verify');
        } else {
            $this->loadCandidateMigrationRunner($backend);
            require_once $this->private . '/backend/src/database.php';
            $runtime = require $this->private . '/config.php';
            if (!is_array($runtime)) throw new RuntimeException('Staging database configuration is invalid.');
            self::assertStagingDatabaseDsn($runtime['GYM_DB_DSN'] ?? null);
            $migrationPath = $this->private . '/migration.php';
            $operator = is_file($migrationPath) ? require $migrationPath : null;
            if (!is_array($operator)) throw new RuntimeException('Staging migration configuration is invalid.');
            self::assertStagingDatabaseDsn($operator['GYM_DB_DSN'] ?? null);
            if (($operator['GYM_DB_DSN'] ?? null) !== ($runtime['GYM_DB_DSN'] ?? null)
                || !is_string($runtime['GYM_DB_USER'] ?? null) || !is_string($operator['GYM_DB_USER'] ?? null)
                || $runtime['GYM_DB_USER'] === '' || $operator['GYM_DB_USER'] === ''
                || strcasecmp($runtime['GYM_DB_USER'], 'root') === 0 || strcasecmp($operator['GYM_DB_USER'], 'root') === 0
                || $operator['GYM_DB_USER'] === $runtime['GYM_DB_USER']) {
                throw new RuntimeException('Staging migration configuration is invalid.');
            }
            $db = database($migrationPath);
            self::assertConnectedStagingDatabase($db);
            $tables = MigrationRunner::tablesFromFile($backend . '/src/GymSchema.php');
            (new MigrationRunner($db, $tables))->run($backend, 'verify');
        }
        $state['stage'] = 'healthy';
        $state['healthCheckedAt'] = gmdate(DATE_ATOM);
        $this->saveState($state);
        return 'healthy';
    }

    private function open(): string
    {
        $state = $this->state();
        if (!is_array($state) || !in_array($state['stage'] ?? '', ['healthy', 'opening', 'complete'], true)) {
            throw new RuntimeException('Only a verified activated release may be opened.');
        }
        if (file_exists($this->updates . '/incomplete') || is_link($this->updates . '/incomplete')) throw new RuntimeException('Incomplete release must be recovered before opening.');
        $workspace = $this->workspace($state);
        $original = $workspace . '/original.htaccess';
        $rules = $this->web . '/.htaccess';
        if (!is_file($original) || is_link($original) || !is_file($rules) || is_link($rules)) throw new RuntimeException('Saved staging rewrite rules are unavailable.');
        $state['stage'] = 'opening';
        $this->saveState($state);
        $state['stage'] = 'complete';
        $state['completedAt'] = gmdate(DATE_ATOM);
        $this->saveState($state);
        // Restore rewrite behavior while the private maintenance marker still
        // blocks every API request. Removing the marker is the final opening step.
        self::atomicWrite($rules, (string) file_get_contents($original), (int) ($state['rulesMode'] ?? 0644));
        $markers = [$this->updates . '/maintenance-pending', $this->updates . '/maintenance'];
        foreach ($markers as $marker) {
            if ((file_exists($marker) || is_link($marker))
                && (is_link($marker) || file_get_contents($marker) !== $state['workspace'] . "\n")) {
                throw new RuntimeException('Maintenance marker does not match this release.');
            }
        }
        foreach ($markers as $marker) {
            if ((file_exists($marker) || is_link($marker)) && !unlink($marker)) {
                throw new RuntimeException('Could not clear maintenance markers.');
            }
        }
        return 'complete';
    }

    private function markFailed(Throwable $error, mixed $action): void
    {
        if (!file_exists($this->updates . '/maintenance') && !is_link($this->updates . '/maintenance')
            && !file_exists($this->updates . '/maintenance-pending') && !is_link($this->updates . '/maintenance-pending')) return;
        try {
            $state = $this->state() ?? [];
            if (($state['stage'] ?? null) === 'failed') return;
            $state['failedFromStage'] = $state['stage'] ?? '';
            $state['failedAction'] = is_string($action) ? $action : '';
            $state['stage'] = 'failed';
            $state['failureClass'] = $error::class;
            $state['failedAt'] = gmdate(DATE_ATOM);
            $this->saveState($state);
        } catch (Throwable) {
            // The maintenance marker and .htaccess gate remain the recovery source of truth.
        }
    }

    private function verifyBackup(array $state): void
    {
        $name = $state['backup'] ?? '';
        $expectedDigest = $state['backupSha256'] ?? '';
        $directory = realpath(getenv('GYM_BACKUP_DIR') ?: '');
        $expectedDirectory = realpath($this->private . '/backups');
        if (!is_string($name) || !preg_match('/^gym-[0-9]{8}-[0-9]{6}-[0-9a-f]{16}\.zip$/D', $name)
            || !is_string($expectedDigest) || !preg_match('/^[a-f0-9]{64}$/D', $expectedDigest)
            || $expectedDirectory === false || $directory !== $expectedDirectory) throw new RuntimeException('Verified staging backup is unavailable.');
        $path = $directory . '/' . $name;
        if (is_link($path) || !is_file($path)) throw new RuntimeException('Verified staging backup is unavailable.');
        $actualDigest = hash_file('sha256', $path);
        if (!is_string($actualDigest) || !hash_equals($expectedDigest, $actualDigest)) {
            throw new RuntimeException('Verified staging backup digest changed.');
        }
        if ($this->backupOverride !== null) return;
        require_once $this->private . '/backend/src/database.php';
        require_once $this->private . '/backend/src/GymSchema.php';
        require_once $this->private . '/backend/src/GymBackup.php';
        self::assertStagingDatabaseDsn(getenv('GYM_DB_DSN') ?: null);
        $db = database();
        self::assertConnectedStagingDatabase($db);
        $checker = new GymBackup($db, getenv('GYM_BACKUP_PASSWORD') ?: '');
        $checker->check($path);
        $verifiedDigest = hash_file('sha256', $path);
        if (!is_string($verifiedDigest) || !hash_equals($expectedDigest, $verifiedDigest)) {
            throw new RuntimeException('Verified staging backup changed during integrity checking.');
        }
    }

    private function assertSameFilesystem(array $live, array $incoming): void
    {
        $device = null;
        foreach (array_keys($live) as $name) {
            $path = file_exists($live[$name]) ? $live[$name] : $incoming[$name];
            $stat = stat($path);
            if (!is_array($stat)) throw new RuntimeException('Release filesystem cannot be verified.');
            $device ??= $stat['dev'];
            if ($device !== $stat['dev']) throw new RuntimeException('Atomic release swaps require one filesystem.');
        }
    }

    private static function atomicWrite(string $path, string $contents, int $mode): void
    {
        $temporary = $path . '.deploy-' . bin2hex(random_bytes(8));
        if (file_put_contents($temporary, $contents, LOCK_EX) !== strlen($contents)
            || !chmod($temporary, $mode & 0777) || !rename($temporary, $path)) {
            if (is_file($temporary)) unlink($temporary);
            throw new RuntimeException('Atomic deployment file update failed.');
        }
    }
}
