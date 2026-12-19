<?php
declare(strict_types=1);

final class StagingBootstrapInstaller
{
    public const PRIVATE_PATH = '/home/aakashsh/domains/staging.aakashshakya.com.np/gym-private';
    public const WEB_PATH = '/home/aakashsh/domains/staging.aakashshakya.com.np/public_html';
    private const MAX_ARCHIVE_BYTES = 67108864;
    private const MAX_UNPACKED_BYTES = 134217728;
    private const TARGETS = [
        'gym-private/deployment/DeploymentGate.php' => 'deployment/DeploymentGate.php',
        'gym-private/deployment/DeploymentAuthenticator.php' => 'deployment/DeploymentAuthenticator.php',
        'gym-private/deployment/StagingDeployment.php' => 'deployment/StagingDeployment.php',
        'gym-private/deployment/DeploymentRequestRouter.php' => 'deployment/DeploymentRequestRouter.php',
        'gym-private/backend/src/DeploymentGate.php' => 'backend/src/DeploymentGate.php',
        'public_html/api/index.php' => 'api/index.php',
    ];

    private string $private;
    private string $web;
    private mixed $operationLock = null;

    public function __construct(?string $private = null, ?string $web = null)
    {
        $test = $private !== null || $web !== null;
        if ($test && (PHP_SAPI !== 'cli' || getenv('GYM_BOOTSTRAP_TEST') !== '1')) {
            throw new RuntimeException('Bootstrap path overrides are test-only.');
        }
        $private ??= self::PRIVATE_PATH;
        $web ??= self::WEB_PATH;
        self::assertTarget($private, $web, !$test);
        $this->private = realpath($private) ?: throw new RuntimeException('Staging private directory is unavailable.');
        $this->web = realpath($web) ?: throw new RuntimeException('Staging document root is unavailable.');
    }

    public static function assertTarget(string $private, string $web, bool $production = true): void
    {
        if (basename($private) !== 'gym-private' || basename($web) !== 'public_html'
            || dirname($private) !== dirname($web)
            || preg_match('~/(?:domains/)?aakashshakya\.com\.np/public_html$~i', str_replace('\\', '/', $web))) {
            throw new RuntimeException('Bootstrap target is not a valid staging layout.');
        }
        if ($production && ($private !== self::PRIVATE_PATH || $web !== self::WEB_PATH)) {
            throw new RuntimeException('Bootstrap refuses every target except the fixed staging paths.');
        }
        if (!is_dir($private) || !is_dir($web) || is_link($private) || is_link($web)
            || realpath($private) !== $private || realpath($web) !== $web) {
            throw new RuntimeException('Staging paths are missing, linked, or non-canonical.');
        }
    }

    public function dryRun(string $archive, string $expectedSha256): array
    {
        $validated = $this->validate($archive, $expectedSha256);
        $this->assertNoIncompleteBootstrap();
        return [
            'sha256' => $validated['sha256'],
            'files' => array_values(array_map(fn(string $target): string => $this->targetPath($target), array_values(self::TARGETS))),
            'creates' => array_values(array_filter([
                $this->private . '/backups/staging-infrastructure-before-<UTC_TIMESTAMP>-<RANDOM_ID>.zip',
                $this->private . '/updates/bootstrap-<UTC_TIMESTAMP>-<RANDOM_ID>/state.json',
                is_file($this->private . '/updates/bootstrap.lock') ? null : $this->private . '/updates/bootstrap.lock',
                is_dir($this->private . '/deployment') ? null : $this->private . '/deployment/',
            ])),
            'configSha256' => $validated['preserved']['config.php'],
            'migrationSha256' => $validated['preserved']['migration.php'],
            'htaccessSha256' => $validated['preserved']['.htaccess'],
        ];
    }

    public function install(string $archive, string $expectedSha256, ?callable $checkpoint = null): string
    {
        $this->acquireOperationLock();
        try { return $this->installLocked($archive, $expectedSha256, $checkpoint); }
        finally { $this->releaseOperationLock(); }
    }

    private function installLocked(string $archive, string $expectedSha256, ?callable $checkpoint): string
    {
        $validated = $this->validate($archive, $expectedSha256);
        $this->assertNoIncompleteBootstrap();
        if (!class_exists(ZipArchive::class)) throw new RuntimeException('PHP ZipArchive is required.');

        $id = gmdate('Ymd-His') . '-' . bin2hex(random_bytes(5));
        $updates = $this->private . '/updates';
        $backups = $this->private . '/backups';
        $work = $updates . '/bootstrap-' . $id;
        if (!is_dir($updates) || is_link($updates) || !is_dir($backups) || is_link($backups)) {
            throw new RuntimeException('Private bootstrap directories are unavailable.');
        }
        $backupName = 'staging-infrastructure-before-' . $id . '.zip';
        $backupPath = $backups . '/' . $backupName;
        $entries = $this->snapshotTargets();
        $this->createAndVerifyBackup($backupPath, $entries);
        if (!mkdir($work, 0700)) throw new RuntimeException('Could not create private bootstrap recovery state.');
        $state = [
            'id' => $id,
            'stage' => 'installing',
            'backup' => $backupName,
            'backupSha256' => hash_file('sha256', $backupPath),
            'preserved' => $validated['preserved'],
            'createdDeploymentDirectory' => !is_dir($this->private . '/deployment'),
            'targets' => [],
        ];
        foreach (self::TARGETS as $entry => $relative) {
            $state['targets'][$relative] = [
                'present' => $entries[$relative]['present'],
                'originalSha256' => $entries[$relative]['sha256'],
                'mode' => $entries[$relative]['mode'],
                'installedSha256' => hash('sha256', $validated['files'][$entry]),
                'done' => false,
            ];
        }
        $this->saveState($work, $state);
        try {
            $deploymentDirectory = $this->private . '/deployment';
            if (!is_dir($deploymentDirectory) && !mkdir($deploymentDirectory, 0700)) {
                throw new RuntimeException('Could not create the private deployment infrastructure directory.');
            }
            if (is_link($deploymentDirectory) || !is_dir($deploymentDirectory)) {
                throw new RuntimeException('Private deployment infrastructure directory is unsafe.');
            }
            foreach (self::TARGETS as $entry => $relative) {
                $this->installFile($work, $relative, $validated['files'][$entry], $state['targets'][$relative]['mode']);
                $state['targets'][$relative]['done'] = true;
                $this->saveState($work, $state);
                if ($checkpoint !== null) $checkpoint($relative);
            }
            $this->assertPreserved($state['preserved']);
            foreach ($state['targets'] as $relative => $target) {
                if (hash_file('sha256', $this->targetPath($relative)) !== $target['installedSha256']) {
                    throw new RuntimeException('Installed infrastructure verification failed.');
                }
            }
            $state['stage'] = 'complete';
            $this->saveState($work, $state);
            foreach (array_values(self::TARGETS) as $relative) {
                $held = $this->targetPath($relative) . '.bootstrap-' . basename($work);
                if (is_file($held) && !unlink($held)) throw new RuntimeException('Could not remove a temporary bootstrap copy.');
            }
            return $id;
        } catch (Throwable $error) {
            throw new RuntimeException('Bootstrap stopped. Use --rollback ' . $id . ' before retrying.', 0, $error);
        }
    }

    public function rollback(string $id): void
    {
        $this->acquireOperationLock();
        try { $this->rollbackLocked($id); }
        finally { $this->releaseOperationLock(); }
    }

    private function rollbackLocked(string $id): void
    {
        if (!preg_match('/^[0-9]{8}-[0-9]{6}-[a-f0-9]{10}$/D', $id)) throw new RuntimeException('Bootstrap ID is invalid.');
        $work = $this->private . '/updates/bootstrap-' . $id;
        if (is_link($work) || !is_dir($work)) throw new RuntimeException('Bootstrap recovery state is unavailable.');
        $statePath = $work . '/state.json';
        $state = json_decode((string) @file_get_contents($statePath), true);
        if (!is_array($state) || ($state['id'] ?? null) !== $id || !in_array($state['stage'] ?? '', ['installing', 'complete', 'rolling-back'], true)) {
            throw new RuntimeException('Bootstrap recovery state is invalid.');
        }
        $backupName = $state['backup'] ?? null;
        $backup = $this->private . '/backups/' . (is_string($backupName) ? $backupName : '');
        if (!is_string($backupName) || $backupName !== 'staging-infrastructure-before-' . $id . '.zip'
            || is_link($backup) || !is_file($backup) || !hash_equals((string) ($state['backupSha256'] ?? ''), (string) hash_file('sha256', $backup))) {
            throw new RuntimeException('Bootstrap backup failed integrity verification.');
        }
        if (array_keys($state['targets'] ?? []) !== array_values(self::TARGETS)) {
            throw new RuntimeException('Bootstrap recovery target list is invalid.');
        }
        $this->assertPreserved($state['preserved'] ?? []);
        $state['stage'] = 'rolling-back';
        $this->saveState($work, $state);
        $zip = new ZipArchive();
        if ($zip->open($backup, ZipArchive::RDONLY) !== true) throw new RuntimeException('Bootstrap backup cannot be opened.');
        try {
            $manifest = json_decode((string) $zip->getFromName('manifest.json'), true);
            if (!is_array($manifest)) throw new RuntimeException('Bootstrap backup manifest is invalid.');
            foreach ($state['targets'] as $relative => $target) {
                $current = $this->targetPath($relative);
                $parent = dirname($current);
                if (is_link($parent) || !is_dir($parent) || realpath($parent) !== $parent) {
                    throw new RuntimeException('Rollback stopped at an unsafe infrastructure directory.');
                }
                if (is_link($current)) throw new RuntimeException('Rollback stopped at a linked infrastructure file.');
                $currentHash = is_file($current) && !is_link($current) ? hash_file('sha256', $current) : null;
                if ($currentHash !== null && !in_array($currentHash, [$target['installedSha256'], $target['originalSha256']], true)) {
                    throw new RuntimeException('Rollback stopped because an infrastructure file changed after bootstrap.');
                }
                $original = $manifest[$relative] ?? null;
                if (!is_array($original)) throw new RuntimeException('Bootstrap backup entry is missing.');
                if (!$original['present']) {
                    if ($currentHash === $target['installedSha256'] && !unlink($current)) throw new RuntimeException('Could not remove a bootstrap-created file.');
                    continue;
                }
                $bytes = $zip->getFromName('files/' . $relative);
                if (!is_string($bytes) || !hash_equals($original['sha256'], hash('sha256', $bytes))) {
                    throw new RuntimeException('Bootstrap backup content verification failed.');
                }
                $this->replaceFile($current, $bytes, (int) $original['mode'], $id . '-rollback');
            }
        } finally {
            $zip->close();
        }
        $this->assertPreserved($state['preserved']);
        foreach (array_values(self::TARGETS) as $relative) {
            $held = $this->targetPath($relative) . '.bootstrap-' . $id;
            if (is_file($held) && !unlink($held)) throw new RuntimeException('Could not remove a temporary bootstrap copy during recovery.');
        }
        $deploymentDirectory = $this->private . '/deployment';
        if (($state['createdDeploymentDirectory'] ?? false) === true && is_dir($deploymentDirectory)) {
            $items = (new FilesystemIterator($deploymentDirectory, FilesystemIterator::SKIP_DOTS));
            if (!$items->valid()) rmdir($deploymentDirectory);
        }
        $state['stage'] = 'rolled-back';
        $this->saveState($work, $state);
    }

    public function verify(string $id): void
    {
        if (!preg_match('/^[0-9]{8}-[0-9]{6}-[a-f0-9]{10}$/D', $id)) throw new RuntimeException('Bootstrap ID is invalid.');
        $work = $this->private . '/updates/bootstrap-' . $id;
        $state = json_decode((string) @file_get_contents($work . '/state.json'), true);
        if (!is_array($state) || ($state['id'] ?? null) !== $id || ($state['stage'] ?? null) !== 'complete') {
            throw new RuntimeException('A completed bootstrap state is required for verification.');
        }
        if (array_keys($state['targets'] ?? []) !== array_values(self::TARGETS)) {
            throw new RuntimeException('Installed bootstrap target list is invalid.');
        }
        $this->assertPreserved($state['preserved'] ?? []);
        foreach ($state['targets'] ?? [] as $relative => $target) {
            $path = $this->targetPath($relative);
            if (is_link($path) || !is_file($path) || !hash_equals((string) ($target['installedSha256'] ?? ''), (string) hash_file('sha256', $path))) {
                throw new RuntimeException('Installed infrastructure file verification failed.');
            }
            $contents = file_get_contents($path);
            if (!is_string($contents)) throw new RuntimeException('Installed infrastructure file is unreadable.');
            try { token_get_all($contents, TOKEN_PARSE); } catch (ParseError) { throw new RuntimeException('Installed PHP syntax verification failed.'); }
        }
        echo "Installed staging infrastructure verified; config, migration config, and .htaccess hashes are unchanged.\n";
    }

    private function validate(string $archive, string $expectedSha256): array
    {
        if (!class_exists(ZipArchive::class)) throw new RuntimeException('PHP ZipArchive is required.');
        $inbox = realpath($this->private . '/inbox');
        $realArchive = realpath($archive);
        if ($inbox === false || is_link($this->private . '/inbox') || $realArchive === false
            || dirname($realArchive) !== $inbox || is_link($archive)
            || !preg_match('/^aa-health-club-update-[a-zA-Z0-9]+-cpanel\.zip$/D', basename($archive))) {
            throw new RuntimeException('Package must be a regular update ZIP in the staging inbox.');
        }
        $size = filesize($realArchive);
        $digest = hash_file('sha256', $realArchive);
        $expectedSha256 = $this->resolveExpectedDigest($expectedSha256, $realArchive, $inbox);
        if ($size === false || $size < 1 || $size > self::MAX_ARCHIVE_BYTES || !is_string($digest)
            || !hash_equals($expectedSha256, $digest)) throw new RuntimeException('Package SHA-256 verification failed.');
        $preserved = [];
        foreach (['config.php', 'migration.php'] as $name) {
            $path = $this->private . '/' . $name;
            if (!is_file($path) || is_link($path) || !is_readable($path)) throw new RuntimeException('Private configuration is unavailable.');
            $preserved[$name] = hash_file('sha256', $path);
        }
        $this->validateConfiguration();
        $rules = $this->web . '/.htaccess';
        if (!is_file($rules) || is_link($rules) || !is_readable($rules)) throw new RuntimeException('Existing staging .htaccess is unavailable.');
        $preserved['.htaccess'] = hash_file('sha256', $rules);
        $deploymentState = $this->private . '/updates/deployment.json';
        if (is_link($deploymentState) || (file_exists($deploymentState) && !is_file($deploymentState))) {
            throw new RuntimeException('Existing deployment state is unsafe.');
        }
        $preserved['deploymentStateSha256'] = is_file($deploymentState) ? hash_file('sha256', $deploymentState) : null;
        foreach (['updates', 'backups', 'inbox', 'backend/src', 'backend/public', 'backend/vendor'] as $directory) {
            $path = $this->private . '/' . $directory;
            if (!is_dir($path) || is_link($path) || realpath($path) !== $path) throw new RuntimeException('Required existing staging directory is unavailable.');
        }
        $bootstrapLock = $this->private . '/updates/bootstrap.lock';
        if (is_link($bootstrapLock) || (file_exists($bootstrapLock) && !is_file($bootstrapLock))) {
            throw new RuntimeException('Bootstrap operation lock path is unsafe.');
        }
        foreach (['api' => $this->web . '/api', 'deployment' => $this->private . '/deployment'] as $name => $directory) {
            if (file_exists($directory) && (is_link($directory) || !is_dir($directory) || realpath($directory) !== $directory)) {
                throw new RuntimeException('Staging ' . $name . ' directory is unsafe.');
            }
            if ($name === 'api' && !is_dir($directory)) throw new RuntimeException('Staging API directory is unavailable.');
        }
        foreach (['backend/src/database.php', 'backend/src/GymSchema.php', 'backend/src/GymBackup.php', 'backend/src/MigrationRunner.php', 'backend/vendor/autoload.php'] as $file) {
            if (!is_file($this->private . '/' . $file) || is_link($this->private . '/' . $file)) throw new RuntimeException('Existing application dependency is unavailable; bootstrap will not install application files.');
        }
        $files = $this->readPackageInfrastructure($realArchive);
        foreach ($files as $name => $contents) {
            try { token_get_all($contents, TOKEN_PARSE); } catch (ParseError) { throw new RuntimeException('Package PHP syntax validation failed.'); }
        }
        $this->verifyImplementation($files);
        return ['files' => $files, 'sha256' => $digest, 'preserved' => $preserved];
    }

    private function validateConfiguration(): void
    {
        $bufferLevel = ob_get_level();
        ob_start();
        try {
            $runtime = require $this->private . '/config.php';
            $migration = require $this->private . '/migration.php';
        } catch (Throwable) {
            throw new RuntimeException('Existing staging configuration could not be validated.');
        } finally {
            while (ob_get_level() > $bufferLevel) @ob_end_clean();
        }
        $dsn = 'mysql:host=localhost;dbname=aakashsh_gym_staging;charset=utf8mb4';
        if (!is_array($runtime) || !is_array($migration)
            || !is_string($runtime['GYM_DB_DSN'] ?? null) || !hash_equals($dsn, $runtime['GYM_DB_DSN'])
            || !is_string($migration['GYM_DB_DSN'] ?? null) || !hash_equals($dsn, $migration['GYM_DB_DSN'])
            || !is_string($runtime['GYM_DB_USER'] ?? null) || $runtime['GYM_DB_USER'] === ''
            || !is_string($migration['GYM_DB_USER'] ?? null) || $migration['GYM_DB_USER'] === ''
            || strcasecmp($runtime['GYM_DB_USER'], 'root') === 0 || strcasecmp($migration['GYM_DB_USER'], 'root') === 0
            || hash_equals($runtime['GYM_DB_USER'], $migration['GYM_DB_USER'])
            || !is_string($runtime['GYM_DEPLOY_HMAC_KEY'] ?? null) || strlen($runtime['GYM_DEPLOY_HMAC_KEY']) < 32
            || !is_string($runtime['GYM_BACKUP_PASSWORD'] ?? null) || strlen($runtime['GYM_BACKUP_PASSWORD']) < 24
            || ($runtime['GYM_BACKUP_DIR'] ?? null) !== $this->private . '/backups') {
            throw new RuntimeException('Staging DB target, separated users, deployment key, or backup settings are invalid.');
        }
    }

    private function resolveExpectedDigest(string $value, string $archive, string $inbox): string
    {
        if (preg_match('/^[a-f0-9]{64}$/D', $value)) return $value;
        $sidecar = realpath($value);
        if ($sidecar === false || dirname($sidecar) !== $inbox || basename($sidecar) !== basename($archive) . '.sha256'
            || is_link($value) || !is_file($sidecar) || !is_readable($sidecar)) {
            throw new RuntimeException('Supply the verified SHA-256 or its matching staging inbox checksum file.');
        }
        $contents = file_get_contents($sidecar);
        if (!is_string($contents) || !preg_match('/^([a-f0-9]{64})  ' . preg_quote(basename($archive), '/') . "\n?$/D", $contents, $match)) {
            throw new RuntimeException('Package checksum file is invalid.');
        }
        return $match[1];
    }

    private function readPackageInfrastructure(string $archive): array
    {
        $zip = new ZipArchive();
        if ($zip->open($archive, ZipArchive::RDONLY) !== true || $zip->numFiles < 1 || $zip->numFiles > 10000) {
            throw new RuntimeException('Package ZIP is invalid.');
        }
        $found = [];
        $seen = [];
        $total = 0;
        try {
            foreach (self::TARGETS as $name => $_) $found[$name] = null;
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $entry = $zip->statIndex($i);
                if (!is_array($entry)) throw new RuntimeException('Package ZIP directory is invalid.');
                $name = $entry['name'];
                $directory = str_ends_with($name, '/');
                $path = rtrim($name, '/');
                if (!preg_match('~^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*$~D', $path)
                    || preg_match('~(?:^|/)\.{1,2}(?:/|$)~', $path) || isset($seen[strtolower($path)])) {
                    throw new RuntimeException('Unsafe or duplicate package path.');
                }
                $seen[strtolower($path)] = true;
                if (!$zip->getExternalAttributesIndex($i, $system, $attributes)
                    || ($system === ZipArchive::OPSYS_UNIX && !in_array(($attributes >> 16) & 0170000, [0, $directory ? 0040000 : 0100000], true))) {
                    throw new RuntimeException('Package links and special files are not allowed.');
                }
                if ($directory) continue;
                $public = preg_match('~^public_html/(?:index\.html|api/index\.php|vite\.svg|members-import-template\.csv|assets/[\w.-]+-[\w-]{8}\.(?:js|css|jpg|jpeg|png|webp|svg|woff2))$~iD', $path) === 1;
                $app = preg_match('~^gym-private/backend/(?:composer\.(?:json|lock)|(?:src|bin)/[\w.-]+|public/index\.php|database/migrations/\d{3}_[\w-]+\.sql|vendor/.+)$~D', $path) === 1
                    && !preg_match('~(?:^|/)\.(?:env(?:\.|$)|git(?:/|$))|(?:^|/)(?:config|migration)\.php$~i', $path);
                $infrastructure = array_key_exists($path, self::TARGETS)
                    || preg_match('~^gym-private/deployment/(?:DeploymentGate|DeploymentAuthenticator|StagingDeployment|DeploymentRequestRouter)\.php$~D', $path) === 1;
                $total += (int) $entry['size'];
                if ((!$public && !$app && !$infrastructure) || $total > self::MAX_UNPACKED_BYTES || $entry['size'] < 0) {
                    throw new RuntimeException('Package contains an unexpected file or exceeds the size limit.');
                }
                if (array_key_exists($path, $found)) {
                    $contents = $zip->getFromIndex($i);
                    if (!is_string($contents) || strlen($contents) !== $entry['size']) throw new RuntimeException('Package infrastructure entry is unreadable.');
                    $found[$path] = $contents;
                }
            }
        } finally { $zip->close(); }
        foreach ($found as $contents) if (!is_string($contents)) throw new RuntimeException('Package is missing required bootstrap infrastructure.');
        return $found;
    }

    private function verifyImplementation(array $files): void
    {
        $auth = $files['gym-private/deployment/DeploymentAuthenticator.php'];
        $handler = $files['gym-private/deployment/StagingDeployment.php'];
        $router = $files['gym-private/deployment/DeploymentRequestRouter.php'];
        if (!str_contains($auth, 'abs($now - (int) $timestamp) > 300')
            || !str_contains($auth, "preg_match('/^[a-f0-9]{32}$/D', \$requestId)")
            || !str_contains($auth, "fopen(\$file, 'x')")
            || !str_contains($handler, "'/home/aakashsh/domains/staging.aakashshakya.com.np/gym-private'")
            || !str_contains($handler, "'/home/aakashsh/domains/staging.aakashshakya.com.np/public_html'")
            || !str_contains($handler, 'DeploymentAuthenticator::verifyAndConsume')
            || !str_contains($handler, 'DeploymentGate::exclusive')
            || !str_contains($router, 'DeploymentGate::shared')
            || !str_contains($router, 'DeploymentAuthenticator::verifyAndConsume')) {
            throw new RuntimeException('Deployment authentication, replay, locking, or staging boundary checks are missing.');
        }
    }

    private function assertNoIncompleteBootstrap(): void
    {
        foreach (glob($this->private . '/updates/bootstrap-*') ?: [] as $path) {
            if (is_link($path)) throw new RuntimeException('An unsafe bootstrap recovery path exists.');
            if (is_dir($path)) {
                $state = json_decode((string) @file_get_contents($path . '/state.json'), true);
                if (!is_array($state) || !in_array($state['stage'] ?? '', ['complete', 'rolled-back'], true)) {
                    throw new RuntimeException('An earlier bootstrap is incomplete; recover it before retrying.');
                }
                if (($state['stage'] ?? '') === 'complete') throw new RuntimeException('Staging infrastructure is already bootstrapped.');
            }
        }
    }

    private function snapshotTargets(): array
    {
        $entries = [];
        foreach (array_values(self::TARGETS) as $relative) {
            $path = $this->targetPath($relative);
            $present = file_exists($path) || is_link($path);
            if (is_link($path) || ($present && !is_file($path))) throw new RuntimeException('Bootstrap target is not a regular file.');
            $contents = $present ? file_get_contents($path) : '';
            if (!is_string($contents)) throw new RuntimeException('Could not read existing infrastructure file.');
            $entries[$relative] = ['present' => $present, 'contents' => $contents,
                'sha256' => $present ? hash('sha256', $contents) : null, 'mode' => $present ? (fileperms($path) & 0777) : 0644];
        }
        return $entries;
    }

    private function createAndVerifyBackup(string $path, array $entries): void
    {
        $zip = new ZipArchive();
        if ($zip->open($path, ZipArchive::CREATE | ZipArchive::EXCL) !== true) throw new RuntimeException('Could not create timestamped bootstrap backup.');
        $manifest = [];
        foreach ($entries as $relative => $entry) {
            $manifest[$relative] = ['present' => $entry['present'], 'sha256' => $entry['sha256'], 'mode' => $entry['mode']];
            if ($entry['present'] && !$zip->addFromString('files/' . $relative, $entry['contents'])) {
                $zip->close();
                throw new RuntimeException('Could not write bootstrap backup.');
            }
        }
        if (!$zip->addFromString('manifest.json', json_encode($manifest, JSON_THROW_ON_ERROR)) || !$zip->close() || !chmod($path, 0600)) {
            throw new RuntimeException('Could not finalize bootstrap backup.');
        }
        $verify = new ZipArchive();
        if ($verify->open($path, ZipArchive::RDONLY) !== true) throw new RuntimeException('Bootstrap backup verification failed.');
        try {
            $saved = json_decode((string) $verify->getFromName('manifest.json'), true);
            if ($saved !== $manifest) throw new RuntimeException('Bootstrap backup manifest verification failed.');
            foreach ($entries as $relative => $entry) {
                if ($entry['present'] && $verify->getFromName('files/' . $relative) !== $entry['contents']) {
                    throw new RuntimeException('Bootstrap backup content verification failed.');
                }
            }
        } finally { $verify->close(); }
    }

    private function installFile(string $work, string $relative, string $contents, int $mode): void
    {
        $target = $this->targetPath($relative);
        $parent = dirname($target);
        if (!is_dir($parent) || is_link($parent)) throw new RuntimeException('Infrastructure target directory is unavailable.');
        $temporary = $work . '/staged-' . hash('sha256', $relative);
        if (file_put_contents($temporary, $contents, LOCK_EX) !== strlen($contents)
            || !chmod($temporary, $mode) || hash_file('sha256', $temporary) !== hash('sha256', $contents)) {
            throw new RuntimeException('Could not stage an infrastructure file.');
        }
        $held = $target . '.bootstrap-' . basename($work);
        if (file_exists($held) || is_link($held)) throw new RuntimeException('Bootstrap recovery path already exists.');
        if (file_exists($target) && !rename($target, $held)) throw new RuntimeException('Could not safely preserve an existing infrastructure file.');
        if (!rename($temporary, $target)) {
            if (file_exists($held)) @rename($held, $target);
            throw new RuntimeException('Could not install an infrastructure file.');
        }
    }

    private function replaceFile(string $target, string $contents, int $mode, string $suffix): void
    {
        $temporary = $target . '.restore-' . $suffix;
        if (file_put_contents($temporary, $contents, LOCK_EX) !== strlen($contents) || !chmod($temporary, $mode)) {
            throw new RuntimeException('Could not stage rollback file.');
        }
        $held = $target . '.rollback-' . $suffix;
        if (file_exists($target) && !rename($target, $held)) throw new RuntimeException('Could not preserve file during rollback.');
        if (!rename($temporary, $target)) {
            if (file_exists($held)) @rename($held, $target);
            throw new RuntimeException('Could not restore a bootstrap file.');
        }
        if (file_exists($held)) unlink($held);
    }

    private function assertPreserved(array $hashes): void
    {
        foreach (['config.php' => $this->private . '/config.php', 'migration.php' => $this->private . '/migration.php', '.htaccess' => $this->web . '/.htaccess'] as $name => $path) {
            if (!isset($hashes[$name]) || is_link($path) || !is_file($path)
                || !hash_equals($hashes[$name], (string) hash_file('sha256', $path))) {
                throw new RuntimeException('Preserved staging configuration or .htaccess changed.');
            }
        }
        $deploymentState = $this->private . '/updates/deployment.json';
        $currentState = is_file($deploymentState) && !is_link($deploymentState) ? hash_file('sha256', $deploymentState) : null;
        if (is_link($deploymentState) || $currentState !== ($hashes['deploymentStateSha256'] ?? null)) {
            throw new RuntimeException('Deployment state changed after bootstrap; rollback will not cross an application release.');
        }
    }

    private function targetPath(string $relative): string
    {
        return str_starts_with($relative, 'api/') ? $this->web . '/' . $relative : $this->private . '/' . $relative;
    }

    private function acquireOperationLock(): void
    {
        $path = $this->private . '/updates/bootstrap.lock';
        if (is_link($path)) throw new RuntimeException('Bootstrap operation lock is unsafe.');
        $lock = fopen($path, 'c');
        if (!is_resource($lock) || !flock($lock, LOCK_EX | LOCK_NB)) {
            if (is_resource($lock)) fclose($lock);
            throw new RuntimeException('Another staging bootstrap operation is running.');
        }
        $this->operationLock = $lock;
    }

    private function releaseOperationLock(): void
    {
        if (is_resource($this->operationLock)) {
            flock($this->operationLock, LOCK_UN);
            fclose($this->operationLock);
        }
        $this->operationLock = null;
    }

    private function saveState(string $work, array $state): void
    {
        $path = $work . '/state.json';
        $temporary = $path . '.tmp';
        $json = json_encode($state, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT);
        if (file_put_contents($temporary, $json, LOCK_EX) !== strlen($json) || !chmod($temporary, 0600) || !rename($temporary, $path)) {
            throw new RuntimeException('Could not persist bootstrap recovery state.');
        }
    }
}

if (PHP_SAPI === 'cli' && realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    try {
        if (($argv[1] ?? '') === '--dry-run' && $argc === 4) {
            $installer = new StagingBootstrapInstaller();
            $report = $installer->dryRun($argv[2], $argv[3]);
            echo "Dry run passed. No files changed.\nSHA-256: {$report['sha256']}\nReplaced infrastructure files:\n";
            foreach ($report['files'] as $file) echo "- $file\n";
            echo "Additional private artifacts/directories created:\n";
            foreach ($report['creates'] as $file) echo "- $file\n";
        } elseif (($argv[1] ?? '') === '--install' && $argc === 4) {
            $installer = new StagingBootstrapInstaller();
            $id = $installer->install($argv[2], $argv[3]);
            echo "Staging infrastructure bootstrap installed. Recovery ID: $id\n";
        } elseif (($argv[1] ?? '') === '--rollback' && $argc === 3) {
            (new StagingBootstrapInstaller())->rollback($argv[2]);
            echo "Staging infrastructure bootstrap rolled back.\n";
        } elseif (($argv[1] ?? '') === '--verify' && $argc === 3) {
            (new StagingBootstrapInstaller())->verify($argv[2]);
        } else {
            fwrite(STDERR, "Usage: php staging-bootstrap.php --dry-run /private/inbox/update.zip SHA256_OR_CHECKSUM_FILE | --install /private/inbox/update.zip SHA256_OR_CHECKSUM_FILE | --verify ID | --rollback ID\n");
            exit(2);
        }
    } catch (Throwable $error) {
        fwrite(STDERR, 'Bootstrap stopped: ' . $error->getMessage() . PHP_EOL);
        exit(1);
    }
}
