<?php
declare(strict_types=1);

require __DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentGate.php';
require __DIR__ . '/../src/GymSchema.php';
require __DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentAuthenticator.php';
require __DIR__ . '/../deploy/shared-hosting/infrastructure/StagingDeployment.php';

function check(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

function request(StagingDeployment $deployment, array $data, ?string $requestId = null, ?string $body = null): array
{
    $data['revision'] ??= str_repeat('a', 40);
    if (($data['action'] ?? null) === 'prepare') $data['sourceRevision'] ??= str_repeat('a', 40);
    $body ??= json_encode($data, JSON_THROW_ON_ERROR);
    $timestamp = (string) time();
    $requestId ??= bin2hex(random_bytes(16));
    return $deployment->handle($body, [
        'timestamp' => $timestamp,
        'request-id' => $requestId,
        'signature' => DeploymentAuthenticator::signature($timestamp, $requestId, $body, getenv('GYM_DEPLOY_HMAC_KEY') ?: ''),
    ]);
}

function responseState(array $response): ?string
{
    return $response[1]['state'] ?? null;
}

$root = sys_get_temp_dir() . '/gym-staging-deploy-' . bin2hex(random_bytes(8));
$private = $root . '/gym-private';
$web = $root . '/public_html';
$backupDirectory = $private . '/backups';
mkdir($private . '/backend/database/migrations', 0700, true);
mkdir($private . '/backend/src', 0700, true);
mkdir($private . '/backend/public', 0700, true);
mkdir($private . '/deployment', 0700, true);
foreach (['DeploymentGate.php', 'DeploymentAuthenticator.php', 'StagingDeployment.php', 'DeploymentRequestRouter.php'] as $infrastructureFile) {
    copy(__DIR__ . '/../deploy/shared-hosting/infrastructure/' . $infrastructureFile,
        $private . '/deployment/' . $infrastructureFile);
}
mkdir($private . '/inbox', 0700, true);
mkdir($backupDirectory, 0700, true);
mkdir($web . '/assets', 0700, true);
mkdir($web . '/api', 0700, true);
file_put_contents($private . '/backend/database/migrations/001_fixture.sql', 'CREATE TABLE fixture (id INT);');
file_put_contents($private . '/backend/src/GymSchema.php', "<?php final class OldSchemaFixture {}\n");
file_put_contents($private . '/backend/public/index.php', "<?php '/api/auth/session' => 'GET'; '/api/members' => 'GET';");
file_put_contents($web . '/.htaccess', "Options -Indexes\nRewriteEngine On\n");
file_put_contents($web . '/index.html', 'old index');
file_put_contents($web . '/assets/old-asset.js', 'old asset');
file_put_contents($web . '/api/index.php', 'old api');
file_put_contents($web . '/vite.svg', 'old vite');
file_put_contents($web . '/members-import-template.csv', 'old csv');
putenv('GYM_DEPLOYMENT_TEST=1');
putenv('GYM_DEPLOY_HMAC_KEY=' . str_repeat('K', 64));
putenv('GYM_BACKUP_DIR=' . $backupDirectory);

function callPrivate(object $target, string $method, array $arguments): mixed
{
    $reflection = new ReflectionMethod($target, $method);
    $reflection->setAccessible(true);
    return $reflection->invokeArgs($target, $arguments);
}

try {
    // Regression: web request path must not pass path overrides to StagingDeployment
    // (constructor rejects overrides outside CLI test fixture, causing HTTP 503).
    $routerSource = (string) file_get_contents(__DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentRequestRouter.php');
    check(!str_contains($routerSource, 'new StagingDeployment($private'), 'router passes path overrides (web 503 regression)');
    check(str_contains($routerSource, 'new StagingDeployment()'), 'router must construct deployment with fixed staging paths');
    check(str_contains($routerSource, 'StagingDeployment::PRIVATE_PATH'), 'router must assert fixed private path');
    // CLI safeguard preserved: overrides without test flag are rejected.
    putenv('GYM_DEPLOYMENT_TEST');
    $rejected = false;
    try { new StagingDeployment($private, $web); } catch (RuntimeException) { $rejected = true; }
    check($rejected, 'path overrides accepted without CLI test flag');
    putenv('GYM_DEPLOYMENT_TEST=1');
    $nonceDir = $root . '/nonces';
    $timestamp = (string) time();
    $requestId = bin2hex(random_bytes(16));
    $body = '{"action":"hold"}';
    $signature = DeploymentAuthenticator::signature($timestamp, $requestId, $body, str_repeat('K', 64));
    check(DeploymentAuthenticator::verifyAndConsume($timestamp, $requestId, $signature, $body, str_repeat('K', 64), $nonceDir, time()), 'valid HMAC was rejected');
    check(!DeploymentAuthenticator::verifyAndConsume($timestamp, $requestId, $signature, $body, str_repeat('K', 64), $nonceDir, time()), 'replayed request ID was accepted');
    $staleTime = (string) (time() - 301);
    $staleId = bin2hex(random_bytes(16));
    $staleSignature = DeploymentAuthenticator::signature($staleTime, $staleId, $body, str_repeat('K', 64));
    check(!DeploymentAuthenticator::verifyAndConsume($staleTime, $staleId, $staleSignature, $body, str_repeat('K', 64), $nonceDir, time()), 'stale timestamp was accepted');
    check(!DeploymentAuthenticator::verifyAndConsume($timestamp, bin2hex(random_bytes(16)), str_repeat('0', 64), $body, str_repeat('K', 64), $nonceDir, time()), 'invalid signature was accepted');
    $homeId = bin2hex(random_bytes(16));
    $homeSig = DeploymentAuthenticator::signature($timestamp, $homeId, '', str_repeat('K', 64), 'GET', '/');
    check(DeploymentAuthenticator::verifyAndConsume($timestamp, $homeId, $homeSig, '', str_repeat('K', 64), $nonceDir, time(), 'GET', '/'), 'signed homepage probe was rejected');
    check(!DeploymentAuthenticator::verifyAndConsume($timestamp, bin2hex(random_bytes(16)), $homeSig, '', str_repeat('K', 64), $nonceDir, time(), 'GET', '/api/any'), 'HMAC was accepted for an arbitrary route');

    // Exercise candidate resolution and runner loading without a database or ZIP extension.
    $candidateWorkspace = $private . '/updates/release-' . bin2hex(random_bytes(12));
    $candidateBackend = $candidateWorkspace . '/gym-private/backend';
    mkdir($candidateBackend . '/src', 0700, true);
    mkdir($candidateBackend . '/database/migrations', 0700, true);
    file_put_contents($candidateBackend . '/src/GymSchema.php', "<?php final class CandidateSchemaFixture {}\n");
    file_put_contents($candidateBackend . '/database/migrations/001_fixture.sql', 'fixture');
    $candidateMarker = $root . '/candidate-runner-used';
    file_put_contents($candidateBackend . '/src/MigrationRunner.php', "<?php final class MigrationRunner { public static function probe(string \$path): void { file_put_contents(\$path, __FILE__); } }\n");
    check(!is_file($private . '/backend/src/MigrationRunner.php'), 'fixture unexpectedly has a live MigrationRunner');
    $deploymentForCandidate = new StagingDeployment($private, $web, static fn (): string => '', static function (): void {});
    $candidateState = ['workspace' => basename($candidateWorkspace)];
    $resolvedCandidate = callPrivate($deploymentForCandidate, 'candidateBackend', [$candidateState]);
    check($resolvedCandidate === realpath($candidateBackend), 'candidate backend path did not resolve inside private workspace');
    callPrivate($deploymentForCandidate, 'loadCandidateMigrationRunner', [$resolvedCandidate]);
    MigrationRunner::probe($candidateMarker);
    check(file_get_contents($candidateMarker) === realpath($candidateBackend . '/src/MigrationRunner.php'),
        'candidate MigrationRunner was not actually loaded and invoked');

    $missingState = ['workspace' => basename($candidateWorkspace)];
    unlink($candidateBackend . '/src/MigrationRunner.php');
    try { callPrivate($deploymentForCandidate, 'candidateBackend', [$missingState]); throw new RuntimeException('missing candidate runner was accepted'); }
    catch (RuntimeException $error) { check(str_contains($error->getMessage(), 'unavailable'), 'missing runner was rejected for an unrelated reason'); }
    // Point at an existing in-workspace file so file_exists succeeds and the
    // candidateBackend() file-level is_link check is the rejecting condition.
    if (@symlink($candidateBackend . '/src/GymSchema.php', $candidateBackend . '/src/MigrationRunner.php')) {
        $symlinkRejected = false;
        try { callPrivate($deploymentForCandidate, 'candidateBackend', [$missingState]); }
        catch (RuntimeException) { $symlinkRejected = true; }
        check($symlinkRejected, 'symlinked candidate runner was accepted');
        unlink($candidateBackend . '/src/MigrationRunner.php');
    } else {
        echo "Symlink-specific candidate path test skipped (symlink creation unavailable).\n";
    }
    // A symlinked parent directory pointing outside is independently rejected.
    $savedSrc = $candidateBackend . '/src-saved';
    rename($candidateBackend . '/src', $savedSrc);
    if (@symlink($root, $candidateBackend . '/src')) {
        try { callPrivate($deploymentForCandidate, 'candidateBackend', [$missingState]); throw new RuntimeException('out-of-workspace candidate source was accepted'); }
        catch (RuntimeException $error) { check(str_contains($error->getMessage(), 'symlink'), 'out-of-workspace source was rejected for an unrelated reason'); }
        unlink($candidateBackend . '/src');
    } else {
        echo "Out-of-workspace symlink test skipped (directory symlink creation unavailable).\n";
    }
    rename($savedSrc, $candidateBackend . '/src');

    // A separate PHP process simulates a runner already loaded from another release.
    $collisionScript = $root . '/runner-collision.php';
    $deploymentSource = realpath(__DIR__ . '/../deploy/shared-hosting/infrastructure/StagingDeployment.php');
    $gateSource = realpath(__DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentGate.php');
    $collisionSource = "<?php\nrequire " . var_export($gateSource, true) . ";\nrequire " . var_export($deploymentSource, true) . ";\nclass MigrationRunner {}\ntry { callPrivate(new StagingDeployment(" . var_export($private, true) . ', ' . var_export($web, true) . "), 'loadCandidateMigrationRunner', [" . var_export($resolvedCandidate, true) . "]); exit(2); } catch (RuntimeException \$e) { exit(str_contains(\$e->getMessage(), 'already loaded') ? 0 : 3); }\nfunction callPrivate(object \$o, string \$m, array \$a): mixed { \$r = new ReflectionMethod(\$o, \$m); \$r->setAccessible(true); return \$r->invokeArgs(\$o, \$a); }\n";
    file_put_contents($collisionScript, $collisionSource);
    exec(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg($collisionScript) . ' 2>&1', $collisionOutput, $collisionStatus);
    check($collisionStatus === 0, 'a runner loaded from another release was silently accepted: ' . implode("\n", $collisionOutput));

    // A fresh PHP process loads the same fixture runner from the activated live backend.
    $liveRunner = $private . '/backend/src/MigrationRunner.php';
    $liveMarker = $root . '/live-runner-used';
    file_put_contents($liveRunner, "<?php final class MigrationRunner { public static function probe(string \$path): void { file_put_contents(\$path, __FILE__); } }\n");
    $liveScript = $root . '/live-runner.php';
    $liveSource = "<?php\nrequire " . var_export($gateSource, true) . ";\nrequire " . var_export($deploymentSource, true) . ";\nfunction callPrivate(object \$o, string \$m, array \$a = []): mixed { \$r = new ReflectionMethod(\$o, \$m); \$r->setAccessible(true); return \$r->invokeArgs(\$o, \$a); }\n\$d = new StagingDeployment(" . var_export($private, true) . ', ' . var_export($web, true) . ");\n\$backend = callPrivate(\$d, 'activatedBackend');\ncallPrivate(\$d, 'loadCandidateMigrationRunner', [\$backend]);\nMigrationRunner::probe(" . var_export($liveMarker, true) . ");\n";
    file_put_contents($liveScript, $liveSource);
    exec(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg($liveScript) . ' 2>&1', $liveOutput, $liveStatus);
    check($liveStatus === 0 && file_get_contents($liveMarker) === realpath($liveRunner),
        'fresh health process did not load and invoke the activated live MigrationRunner: ' . implode("\n", $liveOutput));
    unlink($liveRunner);

    try { callPrivate($deploymentForCandidate, 'candidateBackend', [['workspace' => '../outside']]); throw new RuntimeException('out-of-workspace deployment state was accepted'); }
    catch (RuntimeException $error) { check(str_contains($error->getMessage(), 'state'), 'workspace escape was rejected for an unrelated reason'); }

    StagingDeployment::assertStagingDatabaseDsn('mysql:host=localhost;dbname=aakashsh_gym_staging;charset=utf8mb4');
    foreach ([
        'mysql:host=production.example;dbname=aakashsh_gym_staging;charset=utf8mb4',
        'mysql:host=localhost;unix_socket=/tmp/mysql.sock;dbname=aakashsh_gym_staging;charset=utf8mb4',
        'mysql:host=localhost;dbname=aakashsh_gym;charset=utf8mb4',
        'mysql:host=localhost;dbname=aakashsh_gym_staging;dbname=aakashsh_gym;charset=utf8mb4',
        'mysql:host=localhost;dbname=aakashsh_gym_staging;charset=utf8mb4;port=3307',
    ] as $unsafeDsn) {
        try {
            StagingDeployment::assertStagingDatabaseDsn($unsafeDsn);
            throw new RuntimeException('unexpected database DSN was accepted');
        } catch (RuntimeException $error) {
            check(str_contains($error->getMessage(), 'DSN'), 'database DSN rejection failed for an unrelated reason');
        }
    }

    try {
        StagingDeployment::assertStagingTarget('/home/aakashsh/domains/aakashshakya.com.np/gym-private',
            '/home/aakashsh/domains/aakashshakya.com.np/public_html');
        throw new RuntimeException('production target was accepted');
    } catch (RuntimeException $error) {
        check(str_contains($error->getMessage(), 'staging'), 'production rejection failed for an unrelated reason');
    }

    $shared = DeploymentGate::shared($private);
    check(is_resource($shared), 'shared application lock failed');
    $probe = fopen($private . '/updates/application.lock', 'c');
    check(is_resource($probe) && !flock($probe, LOCK_EX | LOCK_NB), 'exclusive lock did not wait for an in-flight request');
    flock($shared, LOCK_UN);
    fclose($shared);
    check(flock($probe, LOCK_EX | LOCK_NB), 'exclusive lock did not proceed after request completion');
    flock($probe, LOCK_UN);
    fclose($probe);

    if (!class_exists(ZipArchive::class)) {
        echo "Authentication, replay, lock and production-path tests passed; ZIP/state-machine tests skipped (PHP Zip extension missing).\n";
    } else {
        $archiveName = 'aa-health-club-update-Fixture9-cpanel.zip';
        $archivePath = $private . '/inbox/' . $archiveName;
        $zip = new ZipArchive();
        check($zip->open($archivePath, ZipArchive::CREATE | ZipArchive::OVERWRITE) === true, 'could not create fixture ZIP');
        foreach ([
            'gym-private/deployment/DeploymentGate.php' => (string) file_get_contents(__DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentGate.php'),
            'gym-private/deployment/DeploymentAuthenticator.php' => (string) file_get_contents(__DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentAuthenticator.php'),
            'gym-private/deployment/StagingDeployment.php' => (string) file_get_contents(__DIR__ . '/../deploy/shared-hosting/infrastructure/StagingDeployment.php'),
            'gym-private/deployment/DeploymentRequestRouter.php' => (string) file_get_contents(__DIR__ . '/../deploy/shared-hosting/infrastructure/DeploymentRequestRouter.php'),
            'gym-private/backend/vendor/autoload.php' => '<?php',
            'gym-private/backend/src/database.php' => '<?php',
            'gym-private/backend/src/GymSchema.php' => "<?php final class GymSchema { public const TABLES = ['fixture']; }",
            'gym-private/backend/src/MigrationRunner.php' => '<?php',
            'gym-private/backend/bin/migrate.php' => '<?php',
            'gym-private/backend/public/index.php' => "<?php '/api/auth/session' => 'GET'; '/api/members' => 'GET';",
            'gym-private/backend/database/migrations/001_fixture.sql' => 'CREATE TABLE fixture (id INT);',
            'gym-private/backend/database/migrations/002_schema_change.sql' => 'ALTER TABLE fixture ADD COLUMN changed INT;',
            'public_html/index.html' => 'new index',
            'public_html/assets/index-abcd1234.js' => 'new asset',
            'public_html/api/index.php' => 'new api',
            'public_html/vite.svg' => 'new vite',
            'public_html/members-import-template.csv' => 'new csv',
        ] as $path => $contents) check($zip->addFromString($path, $contents), 'could not add fixture ZIP entry');
        check($zip->close(), 'could not close fixture ZIP');
        $digest = hash_file('sha256', $archivePath);
        file_put_contents($archivePath . '.sha256', $digest . '  ' . $archiveName . "\n");

        $unsafe = $root . '/unsafe.zip';
        $zip = new ZipArchive();
        check($zip->open($unsafe, ZipArchive::CREATE | ZipArchive::OVERWRITE) === true, 'could not create unsafe ZIP fixture');
        $zip->addFromString('../outside.txt', 'unsafe');
        $zip->close();
        try {
            StagingDeployment::extractUpdate($unsafe, hash_file('sha256', $unsafe), $root . '/unsafe-extract');
            throw new RuntimeException('unsafe ZIP path was accepted');
        } catch (RuntimeException $error) {
            check(str_contains($error->getMessage(), 'Unsafe'), 'unsafe ZIP rejected unexpectedly');
        }
        foreach (['gym-private/config.php', 'public_html/link.txt'] as $unsafePath) {
            $unsafe = $root . '/unsafe-' . (str_contains($unsafePath, 'config') ? 'config' : 'link') . '.zip';
            $zip = new ZipArchive();
            check($zip->open($unsafe, ZipArchive::CREATE | ZipArchive::OVERWRITE) === true, 'could not create unsafe package fixture');
            $zip->addFromString($unsafePath, 'unexpected');
            if (str_contains($unsafePath, 'link')) {
                check($zip->setExternalAttributesName($unsafePath, ZipArchive::OPSYS_UNIX, 0120777 << 16), 'could not mark ZIP symlink fixture');
            }
            $zip->close();
            try {
                StagingDeployment::extractUpdate($unsafe, hash_file('sha256', $unsafe), $root . '/unsafe-extract');
                throw new RuntimeException('unexpected or linked ZIP file was accepted');
            } catch (RuntimeException $error) {
                check(str_contains($error->getMessage(), 'Unexpected') || str_contains($error->getMessage(), 'Links'), 'unsafe ZIP rejected unexpectedly');
            }
        }

        $failBackup = true;
        $failMigration = true;
        $backup = static function (string $private) use (&$failBackup, $backupDirectory): string {
            if ($failBackup) throw new RuntimeException('fixture backup failure');
            $path = $backupDirectory . '/gym-20261219-120000-0123456789abcdef.zip';
            file_put_contents($path, 'verified fixture backup');
            return $path;
        };
        $migrate = static function (string $private, string $backend, string $mode) use (&$failMigration): void {
            check(str_contains(str_replace('\\', '/', $backend), '/updates/release-') && is_file($backend . '/src/MigrationRunner.php')
                && is_file($backend . '/src/GymSchema.php') && is_dir($backend . '/database/migrations'),
                'migration phase did not receive the validated candidate backend');
            check($mode === 'apply', 'migration phase used the wrong mode');
            if ($failMigration) throw new RuntimeException('fixture migration failure');
        };
        $deployment = new StagingDeployment($private, $web, $backup, $migrate);
        $unauthenticated = $deployment->handle('{}', [
            'timestamp' => (string) time(), 'request-id' => bin2hex(random_bytes(16)), 'signature' => str_repeat('0', 64),
        ]);
        check($unauthenticated[0] === 401 && !is_file($private . '/updates/deployment.json'),
            'unauthenticated deployment request reached state-changing logic');
        $badName = request($deployment, ['action' => 'prepare', 'archive' => '../' . $archiveName, 'sha256' => $digest]);
        check($badName[0] !== 200 && !is_file($private . '/updates/maintenance'), 'invalid archive name reached maintenance');
        check(request($deployment, ['action' => 'prepare', 'archive' => $archiveName, 'sha256' => $digest,
            'revision' => str_repeat('b', 40)])[0] === 409, 'new package was mislabeled as another Git revision');
        $prepareRequest = ['action' => 'prepare', 'archive' => $archiveName, 'sha256' => $digest];
        check(responseState(request($deployment, $prepareRequest)) === 'prepared', 'valid release was not prepared');
        check(responseState(request($deployment, $prepareRequest)) === 'prepared', 'replayed successful prepare phase was not idempotent');
        check(responseState(request($deployment, ['action' => 'prepare', 'archive' => 'aa-health-club-update-Rerun8-cpanel.zip', 'sha256' => str_repeat('f', 64)])) === 'prepared', 'same-revision prepare retry did not reuse the verified prior package');
        check(request($deployment, ['action' => 'hold', 'revision' => str_repeat('b', 40)])[0] === 409
            && !is_file($private . '/updates/maintenance-pending'), 'different Git revision advanced the prepared release');

        $deployLock = fopen($private . '/updates/deployment.lock', 'c');
        check(is_resource($deployLock) && flock($deployLock, LOCK_EX | LOCK_NB), 'could not acquire deployment concurrency fixture lock');
        $concurrent = request($deployment, ['action' => 'hold']);
        check($concurrent[0] === 409, 'concurrent activation was not rejected');
        flock($deployLock, LOCK_UN);
        fclose($deployLock);

        check(responseState(request($deployment, ['action' => 'hold'])) === 'held', 'maintenance hold failed');
        $heldState = json_decode((string) file_get_contents($private . '/updates/deployment.json'), true);
        file_put_contents($private . '/updates/maintenance-pending', $heldState['workspace'] . "\n");
        check(responseState(request($deployment, ['action' => 'hold'])) === 'held', 'hold retry could not recover a leftover pending marker');
        check(!is_file($private . '/updates/maintenance-pending'), 'hold retry left maintenance-pending behind');
        check(responseState(request($deployment, ['action' => 'hold'])) === 'held', 'replayed successful hold phase was not idempotent');
        check(is_file($private . '/updates/maintenance') && str_contains(file_get_contents($web . '/.htaccess'), 'R=503'), 'maintenance gate was not persisted');
        check(request($deployment, ['action' => 'backup'])[0] === 409, 'backup failure was not reported');
        check(is_file($private . '/updates/maintenance'), 'backup failure cleared maintenance');
        check(request($deployment, ['action' => 'open'])[0] === 409, 'failed deployment reopened automatically');
        $failBackup = false;
        $deployment = new StagingDeployment($private, $web, $backup, $migrate);
        check(responseState(request($deployment, ['action' => 'backup'])) === 'backed_up', 'failed backup phase could not safely resume');
        check(responseState(request($deployment, ['action' => 'backup'])) === 'backed_up', 'replayed successful backup phase was not idempotent');
        $backupPath = $backupDirectory . '/gym-20261219-120000-0123456789abcdef.zip';
        $backupContents = file_get_contents($backupPath);
        $migrationCalls = 0;
        $migrate = static function () use (&$failMigration, &$migrationCalls): void {
            $migrationCalls++;
            if ($failMigration) throw new RuntimeException('fixture migration failure');
        };
        $deployment = new StagingDeployment($private, $web, $backup, $migrate);
        file_put_contents($backupPath, 'tampered backup fixture');
        $callsBeforeTamperedBackup = $migrationCalls;
        check(request($deployment, ['action' => 'migrate'])[0] === 409, 'changed backup digest was accepted');
        check($migrationCalls === $callsBeforeTamperedBackup, 'migration ran before backup digest verification');
        file_put_contents($backupPath, $backupContents);
        $migrate = static function (string $private, string $backend, string $mode) use (&$failMigration): void {
            $normalizedBackend = str_replace('\\', '/', $backend);
            $normalizedUpdates = rtrim(str_replace('\\', '/', (string) realpath($private . '/updates')), '/');
            check(preg_match('~^' . preg_quote($normalizedUpdates, '~') . '/release-[a-f0-9]{24}/gym-private/backend$~D', $normalizedBackend) === 1
                && is_file($backend . '/src/MigrationRunner.php')
                && is_file($backend . '/src/GymSchema.php') && is_dir($backend . '/database/migrations'),
                'migration phase did not receive the validated workspace candidate backend');
            check($mode === 'apply', 'migration retry used the wrong mode');
            if ($failMigration) throw new RuntimeException('fixture migration failure');
        };
        check(request($deployment, ['action' => 'migrate'])[0] === 409, 'migration failure was not reported');
        check(is_file($private . '/updates/maintenance'), 'migration failure cleared maintenance');
        $failMigration = false;
        $deployment = new StagingDeployment($private, $web, $backup, $migrate);
        check(responseState(request($deployment, ['action' => 'migrate'])) === 'migrated', 'failed migration phase could not safely resume');
        check(responseState(request($deployment, ['action' => 'migrate'])) === 'migrated', 'replayed successful migration phase was not idempotent');
        check(responseState(request($deployment, ['action' => 'activate'])) === 'activated', 'release activation failed');
        check(responseState(request($deployment, ['action' => 'activate'])) === 'activated', 'replayed successful activation phase was not idempotent');
        check(file_get_contents($web . '/index.html') === 'new index', 'new release was not switched into place');
        $migrate = static function (string $private, string $backend, string $mode) use (&$failMigration): void {
            check($backend === realpath($private . '/backend') && is_file($backend . '/src/MigrationRunner.php')
                && is_file($backend . '/src/GymSchema.php') && is_dir($backend . '/database/migrations'),
                'health phase did not receive the validated activated live backend');
            check($mode === 'verify', 'health phase used the wrong mode');
            if ($failMigration) throw new RuntimeException('fixture migration failure');
        };
        $deployment = new StagingDeployment($private, $web, $backup, $migrate);
        $failMigration = true;
        check(request($deployment, ['action' => 'health'])[0] === 409, 'health failure was not reported');
        check(is_file($private . '/updates/maintenance'), 'health failure cleared maintenance');
        $failMigration = false;
        $deployment = new StagingDeployment($private, $web, $backup, $migrate);
        check(responseState(request($deployment, ['action' => 'health'])) === 'healthy', 'deployment health phase could not recover');
        check(responseState(request($deployment, ['action' => 'health'])) === 'healthy', 'replayed successful health phase was not idempotent');
        $completeState = json_decode((string) file_get_contents($private . '/updates/deployment.json'), true);
        check(($completeState['schemaChanges'] ?? null) === true && ($completeState['codeRollback'] ?? null) === false,
            'schema-changing activation did not disable code rollback');
        file_put_contents($private . '/updates/maintenance-pending', $completeState['workspace'] . "\n");
        check(DeploymentGate::shared($private) === false, 'pending maintenance did not block new requests');
        check(responseState(request($deployment, ['action' => 'open'])) === 'complete', 'verified release did not open');
        check(responseState(request($deployment, ['action' => 'open'])) === 'complete', 'replayed successful open phase was not idempotent');
        check(!is_file($private . '/updates/maintenance') && !is_file($private . '/updates/maintenance-pending')
            && !str_contains(file_get_contents($web . '/.htaccess'), 'R=503'), 'successful open left maintenance active');
        check(count(glob($private . '/updates/release-*/previous/index.html')) === 1, 'previous release was not retained');

        // Reapply an identical migration set as a code-only release and assert rollback remains allowed.
        $codeArchiveName = 'aa-health-club-update-CodeOnly8-cpanel.zip';
        $codeArchive = $private . '/inbox/' . $codeArchiveName;
        check(copy($archivePath, $codeArchive), 'could not copy code-only fixture package');
        file_put_contents($codeArchive . '.sha256', hash_file('sha256', $codeArchive) . '  ' . $codeArchiveName . "\n");
        $nextRevision = str_repeat('b', 40);
        $codePrepare = request($deployment, ['action' => 'prepare', 'archive' => $codeArchiveName,
            'sha256' => hash_file('sha256', $codeArchive), 'revision' => $nextRevision, 'sourceRevision' => $nextRevision]);
        check(responseState($codePrepare) === 'prepared', 'code-only fixture release was not prepared');
        $migrate = static function (string $private, string $backend, string $mode): void {};
        $deployment = new StagingDeployment($private, $web, $backup, $migrate);
        foreach (['hold' => 'held', 'backup' => 'backed_up', 'migrate' => 'migrated', 'activate' => 'activated'] as $action => $expected) {
            check(responseState(request($deployment, ['action' => $action, 'revision' => $nextRevision])) === $expected,
                'code-only release phase failed: ' . $action);
        }
        $codeOnlyState = json_decode((string) file_get_contents($private . '/updates/deployment.json'), true);
        check(($codeOnlyState['schemaChanges'] ?? null) === false && ($codeOnlyState['codeRollback'] ?? null) === true,
            'code-only activation did not preserve code rollback eligibility');
        echo "HMAC, replay, concurrency, failure recovery, unsafe ZIP, production-path and state-machine tests passed.\n";
    }
} finally {
    $remove = static function (string $path) use (&$remove): void {
        if (is_link($path) || is_file($path)) { unlink($path); return; }
        if (!is_dir($path)) return;
        foreach (new FilesystemIterator($path, FilesystemIterator::SKIP_DOTS) as $entry) $remove($entry->getPathname());
        rmdir($path);
    };
    $remove($root);
}
