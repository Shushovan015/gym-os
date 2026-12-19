<?php
declare(strict_types=1);

require __DIR__ . '/../deploy/shared-hosting/staging-bootstrap.php';

function bootstrapCheck(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

function bootstrapFixture(string $root): array
{
    $private = $root . '/gym-private';
    $web = $root . '/public_html';
    foreach ([$private . '/inbox', $private . '/updates', $private . '/backups', $private . '/backend/src',
        $private . '/backend/public', $private . '/backend/vendor', $web . '/api'] as $directory) {
        mkdir($directory, 0700, true);
    }
    mkdir($private . '/backend/database/migrations', 0700, true);
    mkdir($web . '/assets', 0700, true);
    $runtimeConfig = "<?php echo 'fixture-secret-marker'; return ['GYM_DB_DSN'=>'mysql:host=localhost;dbname=aakashsh_gym_staging;charset=utf8mb4','GYM_DB_USER'=>'staging_app','GYM_DEPLOY_HMAC_KEY'=>'" . str_repeat('H', 64) . "','GYM_BACKUP_PASSWORD'=>'" . str_repeat('B', 24) . "','GYM_BACKUP_DIR'=>'" . $private . "/backups'];";
    $migrationConfig = "<?php return ['GYM_DB_DSN'=>'mysql:host=localhost;dbname=aakashsh_gym_staging;charset=utf8mb4','GYM_DB_USER'=>'staging_ddl'];";
    foreach (['config.php' => $runtimeConfig, 'migration.php' => $migrationConfig] as $name => $contents) {
        file_put_contents($private . '/' . $name, $contents);
    }
    file_put_contents($web . '/.htaccess', 'existing-host-rules');
    foreach (['database.php', 'GymSchema.php', 'GymBackup.php', 'MigrationRunner.php', 'Members.php'] as $name) {
        file_put_contents($private . '/backend/src/' . $name, 'preserve-' . $name);
    }
    file_put_contents($private . '/backend/vendor/autoload.php', '<?php');
    foreach (['members' => 'member-upload', 'catalog' => 'catalog-upload'] as $name => $contents) {
        mkdir($private . '/' . $name, 0700, true);
        file_put_contents($private . '/' . $name . '/keep.dat', $contents);
    }
    file_put_contents($private . '/backups/existing-backup.dat', 'keep-backup');
    file_put_contents($private . '/updates/existing-state.dat', 'keep-state');
    file_put_contents($private . '/inbox/existing-upload.dat', 'keep-upload');
    file_put_contents($private . '/logs.dat', 'keep-log');
    file_put_contents($private . '/sessions.dat', 'keep-session');
    file_put_contents($private . '/database-marker.dat', 'keep-database');
    file_put_contents($private . '/backend/database/migrations/001_existing.sql', 'keep-migration');
    file_put_contents($web . '/assets/old-asset-abcdefgh.js', 'keep-frontend');
    file_put_contents($private . '/backend/src/DeploymentGate.php', 'old-gate-shim');
    file_put_contents($web . '/api/index.php', 'old-wrapper');
    return [$private, $web];
}

function bootstrapPackage(string $private, array $extra = []): array
{
    $name = 'aa-health-club-update-Fixture9-cpanel.zip';
    $path = $private . '/inbox/' . $name;
    $zip = new ZipArchive();
    bootstrapCheck($zip->open($path, ZipArchive::CREATE | ZipArchive::OVERWRITE) === true, 'could not create fixture package');
    $sources = [
        'public_html/api/index.php' => __DIR__ . '/../deploy/shared-hosting/public/api/index.php',
        'gym-private/deployment/DeploymentGate.php' => __DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentGate.php',
        'gym-private/deployment/DeploymentAuthenticator.php' => __DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentAuthenticator.php',
        'gym-private/deployment/StagingDeployment.php' => __DIR__ . '/../deploy/shared-hosting/infrastructure/StagingDeployment.php',
        'gym-private/deployment/DeploymentRequestRouter.php' => __DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentRequestRouter.php',
        'gym-private/backend/src/DeploymentGate.php' => __DIR__ . '/../src/DeploymentGate.php',
    ];
    foreach ($sources as $entry => $source) bootstrapCheck($zip->addFromString($entry, (string) file_get_contents($source)), 'could not add package infrastructure');
    $zip->addFromString('gym-private/backend/src/Members.php', 'application-release-must-not-be-installed');
    $zip->addFromString('gym-private/backend/database/migrations/030_future.sql', 'migration-must-not-run');
    $zip->addFromString('public_html/assets/app-abcdefgh.js', 'frontend-must-not-be-installed');
    foreach ($extra as $entry => $contents) $zip->addFromString($entry, $contents);
    bootstrapCheck($zip->close(), 'could not close fixture package');
    $digest = hash_file('sha256', $path);
    file_put_contents($path . '.sha256', $digest . '  ' . $name . "\n");
    return [$path, $digest];
}

if (!class_exists(ZipArchive::class)) {
    echo "Bootstrap tests skipped (PHP Zip extension missing).\n";
    exit(0);
}
putenv('GYM_BOOTSTRAP_TEST=1');
$root = sys_get_temp_dir() . '/gym-bootstrap-' . bin2hex(random_bytes(6));
mkdir($root, 0700);
try {
    $applicationRouter = (string) file_get_contents(__DIR__ . '/../public/index.php');
    $feeWorker = (string) file_get_contents(__DIR__ . '/../bin/membership-fees.php');
    $gateShim = (string) file_get_contents(__DIR__ . '/../src/DeploymentGate.php');
    bootstrapCheck(!str_contains($applicationRouter, "'/api/deploy'")
        && !str_contains($applicationRouter, 'DeploymentAuthenticator')
        && str_contains($feeWorker, "/../src/DeploymentGate.php")
        && str_contains($gateShim, "/deployment/DeploymentGate.php")
        && str_contains((string) file_get_contents(__DIR__ . '/../../scripts/package-php.mjs'), 'join(template, "infrastructure")'),
        'deployment routing or lock dependency is not separated from application release code');
    [$private, $web] = bootstrapFixture($root);
    [$package, $digest] = bootstrapPackage($private);
    $installer = new StagingBootstrapInstaller($private, $web);
    $beforeConfig = hash_file('sha256', $private . '/config.php');
    $beforeMigration = hash_file('sha256', $private . '/migration.php');
    $beforeRules = hash_file('sha256', $web . '/.htaccess');
    $dry = $installer->dryRun($package, $package . '.sha256');
    bootstrapCheck(count($dry['files']) === 6 && !is_dir($private . '/deployment'), 'dry run changed files or reported wrong targets');
    bootstrapCheck(hash_file('sha256', $private . '/config.php') === $beforeConfig, 'dry run changed config');

    $interruptedId = null;
    try {
        $installer->install($package, $digest, static function () use (&$interruptedId): void {
            throw new RuntimeException('fixture interruption');
        });
    } catch (RuntimeException $error) {
        bootstrapCheck(preg_match('/rollback ([0-9]{8}-[0-9]{6}-[a-f0-9]{10})/', $error->getMessage(), $match) === 1,
            'interrupted install did not provide a recovery ID');
        $interruptedId = $match[1];
    }
    bootstrapCheck(is_string($interruptedId), 'interrupted installation was not simulated');
    $installer->rollback($interruptedId);
    bootstrapCheck(file_get_contents($web . '/api/index.php') === 'old-wrapper', 'interrupted install rollback did not restore wrapper');
    bootstrapCheck(file_get_contents($private . '/backend/src/DeploymentGate.php') === 'old-gate-shim', 'interrupted rollback did not restore existing gate');
    bootstrapCheck(!is_file($private . '/deployment/DeploymentGate.php'), 'interrupted rollback left a bootstrap-only file active');

    $id = $installer->install($package, $digest);
    $installer->verify($id);
    bootstrapCheck(file_get_contents($private . '/deployment/DeploymentAuthenticator.php') === file_get_contents(__DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentAuthenticator.php'), 'infrastructure file was not installed');
    bootstrapCheck(file_get_contents($private . '/backend/src/Members.php') === 'preserve-Members.php', 'application source was overwritten');
    bootstrapCheck(hash_file('sha256', $private . '/config.php') === $beforeConfig
        && hash_file('sha256', $private . '/migration.php') === $beforeMigration, 'private configuration changed');
    bootstrapCheck(hash_file('sha256', $web . '/.htaccess') === $beforeRules, '.htaccess changed');
    foreach (['members/keep.dat', 'catalog/keep.dat', 'backups/existing-backup.dat', 'updates/existing-state.dat',
        'inbox/existing-upload.dat', 'logs.dat', 'sessions.dat', 'database-marker.dat',
        'backend/database/migrations/001_existing.sql'] as $path) bootstrapCheck(is_file($private . '/' . $path), 'user data was removed');
    bootstrapCheck(file_get_contents($web . '/assets/old-asset-abcdefgh.js') === 'keep-frontend', 'frontend assets were overwritten');
    file_put_contents($private . '/updates/deployment.json', '{"stage":"complete","revision":"future"}');
    try { $installer->rollback($id); throw new RuntimeException('rollback crossed a later app release'); }
    catch (RuntimeException $error) { bootstrapCheck(str_contains($error->getMessage(), 'Deployment state changed'), 'later-release rollback guard failed for wrong reason'); }
    unlink($private . '/updates/deployment.json');
    $installer->rollback($id);
    bootstrapCheck(file_get_contents($web . '/api/index.php') === 'old-wrapper', 'rollback did not restore previous wrapper');
    bootstrapCheck(!is_dir($private . '/deployment'), 'rollback did not remove newly created deployment directory');

    $validConfig = file_get_contents($private . '/config.php');
    file_put_contents($private . '/config.php', str_replace('aakashsh_gym_staging', 'production_database', $validConfig));
    try { $installer->dryRun($package, $digest); throw new RuntimeException('production database configuration accepted'); }
    catch (RuntimeException $error) { bootstrapCheck(str_contains($error->getMessage(), 'Staging DB target'), 'unsafe config failed for wrong reason'); }
    file_put_contents($private . '/config.php', $validConfig);

    [$badPath, $badDigest] = bootstrapPackage($private, ['../escaped.php' => 'bad']);
    try { $installer->dryRun($badPath, $badDigest); throw new RuntimeException('path traversal package accepted'); }
    catch (RuntimeException $error) { bootstrapCheck(str_contains($error->getMessage(), 'Unsafe'), 'path traversal failed for wrong reason'); }
    [$unexpectedPath, $unexpectedDigest] = bootstrapPackage($private, ['gym-private/config.php' => 'overwrite']);
    try { $installer->dryRun($unexpectedPath, $unexpectedDigest); throw new RuntimeException('unexpected package entry accepted'); }
    catch (RuntimeException $error) { bootstrapCheck(str_contains($error->getMessage(), 'unexpected'), 'unexpected package entry failed for wrong reason'); }
    try {
        StagingBootstrapInstaller::assertTarget('/home/aakashsh/domains/aakashshakya.com.np/gym-private',
            '/home/aakashsh/domains/aakashshakya.com.np/public_html');
        throw new RuntimeException('production path accepted');
    } catch (RuntimeException $error) { bootstrapCheck(str_contains($error->getMessage(), 'staging'), 'production path failed for wrong reason'); }
    echo "Bootstrap install, dry-run, rollback, interruption, traversal, unexpected-file, production-path, and preservation tests passed.\n";
} finally {
    $remove = static function (string $path) use (&$remove): void {
        if (is_dir($path) && !is_link($path)) {
            foreach (new FilesystemIterator($path, FilesystemIterator::SKIP_DOTS) as $entry) $remove($entry->getPathname());
            rmdir($path);
        } elseif (file_exists($path) || is_link($path)) unlink($path);
    };
    $remove($root);
}
