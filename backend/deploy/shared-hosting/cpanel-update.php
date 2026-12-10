<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    exit(2);
}

umask(0077);

final class UpdateFailure extends RuntimeException {}

function demand(bool $condition, string $message): void
{
    if (!$condition) {
        throw new UpdateFailure($message);
    }
}

function inside(string $path, string $parent): bool
{
    return str_starts_with($path, $parent . DIRECTORY_SEPARATOR);
}

function store(string $file, string $contents, int $mode = 0600): void
{
    $temporary = $file . '.update-' . bin2hex(random_bytes(6));
    try {
        demand(file_put_contents($temporary, $contents) === strlen($contents)
            && chmod($temporary, $mode) && rename($temporary, $file), 'Could not write update state or web rules.');
    } finally {
        if (is_file($temporary)) {
            unlink($temporary);
        }
    }
}

function runCommand(array $arguments, array $settings = []): void
{
    $process = proc_open($arguments, [STDIN, STDOUT, STDERR], $pipes, null, array_replace(getenv(), $settings));
    demand(is_resource($process) && proc_close($process) === 0, 'Backup or migration check failed. Review the preceding command output.');
}

function schemaFiles(string $backend): array
{
    $files = [];
    foreach (glob($backend . '/database/migrations/*.sql') ?: [] as $file) {
        $sql = file_get_contents($file);
        demand(is_string($sql), 'Cannot read a migration file.');
        $files[basename($file)] = hash('sha256', str_replace("\r\n", "\n", $sql));
    }
    demand($files !== [], 'No migrations found.');
    return $files;
}

function unpackUpdate(string $archive, string $digest, string $target): void
{
    demand(preg_match('/^[a-f0-9]{64}$/D', $digest) === 1, 'Supply the approved SHA-256 digest in lowercase.');
    $zip = new ZipArchive();
    $file = fopen($archive, 'rb');
    demand(is_resource($file), 'Cannot open the update archive.');
    // Copy to private storage before hashing and extraction so an upload cannot change verified bytes.
    $local = $target . '/payload.zip';
    $copy = fopen($local, 'xb');
    demand(is_resource($copy), 'Cannot create private copy of update archive.');
    $bytes = stream_copy_to_stream($file, $copy, 64 * 1024 * 1024 + 1);
    fclose($file);
    fclose($copy);
    demand($bytes !== false && $bytes <= 64 * 1024 * 1024 && hash_file('sha256', $local) === $digest,
        'Update ZIP is too large or its checksum differs.');
    demand($zip->open($local, ZipArchive::RDONLY) === true, 'Invalid update ZIP.');
    try {
        $seen = [];
        $size = 0;
        demand($zip->numFiles <= 10000, 'Too many ZIP entries.');
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $entry = $zip->statIndex($i);
            demand(is_array($entry), 'Cannot read a ZIP entry.');
            $name = $entry['name'];
            $directory = str_ends_with($name, '/');
            $path = rtrim($name, '/');
            demand(preg_match('~^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*$~D', $path) === 1
                && !preg_match('~(?:^|/)\.(?:/|$)|(?:^|/)\.\.(?:/|$)~', $path)
                && !isset($seen[strtolower($path)]), 'Unsafe or repeated ZIP path.');
            $seen[strtolower($path)] = true;
            demand($zip->getExternalAttributesIndex($i, $system, $attributes)
                && ($system !== ZipArchive::OPSYS_UNIX
                    || in_array(($attributes >> 16) & 0170000, [0, $directory ? 0040000 : 0100000], true)),
                'Links and special files are not allowed in an update.');
            if ($directory) {
                continue;
            }

            $publicFile = preg_match('~^public_html/(?:index\.html|api/index\.php|vite\.svg|members-import-template\.csv|assets/[\w.-]+-[\w-]{8}\.(?:js|css|jpg|jpeg|png|webp|svg|woff2))$~iD', $path);
            $backendFile = preg_match('~^gym-private/backend/(?:composer\.(?:json|lock)|(?:src|bin)/[\w.-]+|public/index\.php|database/migrations/\d{3}_[\w-]+\.sql|vendor/.+)$~D', $path)
                && !preg_match('~(?:^|/)\.(?:env(?:\.|$)|git(?:/|$))|(?:^|/)(?:config|migration)\.php$~i', $path);
            $size += $entry['size'];
            demand(($publicFile || $backendFile) && $size <= 128 * 1024 * 1024, 'Unexpected file or size in update archive.');
            $destination = $target . '/' . $path;
            demand(is_dir(dirname($destination)) || mkdir(dirname($destination), 0700, true), 'Cannot create extraction directory.');
            $input = $zip->getStream($name);
            $output = fopen($destination, 'xb');
            demand(is_resource($input) && is_resource($output), 'Cannot extract update file.');
            $written = stream_copy_to_stream($input, $output, $entry['size'] + 1);
            fclose($input);
            fclose($output);
            demand($written === $entry['size'] && chmod($destination, $publicFile ? 0644 : 0600), 'Incomplete update file.');
        }
    } finally {
        $zip->close();
    }
}

function replacePaths(array $live, array $incoming, string $previous): void
{
    foreach ($live as $name => $path) {
        demand((is_dir($incoming[$name]) || is_file($incoming[$name]))
            && (is_dir($path) || is_file($path)) && !is_link($path), "Missing or linked release path: $name.");
    }
    foreach ($live as $name => $path) {
        demand(rename($path, "$previous/$name") && rename($incoming[$name], $path), "Replacement failed: $name. Keep maintenance enabled.");
    }
}

function restorePaths(array $live, string $previous): void
{
    foreach ($live as $name => $path) {
        $saved = "$previous/$name";
        if (!file_exists($saved)) {
            continue;
        }
        if (file_exists($path)) {
            demand(rename($path, "$previous/rejected-$name-" . bin2hex(random_bytes(4))), "Cannot set aside $name.");
        }
        demand(rename($saved, $path), "Cannot restore $name.");
    }
}

try {
    demand(count($argv) >= 3, 'Usage: php cpanel-update.php DOCROOT hold|open|apply|rollback [ZIP SHA256 BACKUP [--migrate]]');
    $private = __DIR__;
    $web = realpath($argv[1]);
    demand($web !== false && dirname($web) === dirname($private) && $web !== $private
        && basename($private) === 'gym-private' && is_file("$private/config.php") && is_file("$web/.htaccess"),
        'Use the installed sibling public document root and gym-private directory.');
    $state = "$private/updates";
    demand(!is_link($state) && (is_dir($state) || mkdir($state, 0700)), 'Cannot use the private updates directory.');
    $lock = fopen("$state/lock", 'c');
    demand(is_resource($lock) && flock($lock, LOCK_EX | LOCK_NB), 'Another update is running.');
    $rules = "$web/.htaccess";
    demand(!is_link($rules) && is_file($rules), 'A regular .htaccess is required.');
    $rulesMode = fileperms($rules);
    demand(is_int($rulesMode), 'Cannot read .htaccess permissions.');
    $savedRules = "$state/held.htaccess";
    $gate = "# A&A update maintenance\nRewriteEngine On\nErrorDocument 503 default\n"
        . "RewriteRule ^(?!\\.well-known/(?:acme-challenge|pki-validation)/) - [R=503,L]\n";
    $oldRules = is_file($savedRules) ? file_get_contents($savedRules) : false;
    $mode = $argv[2];
    if ($mode === 'hold' && count($argv) === 3) {
        if ($oldRules === false) {
            $oldRules = file_get_contents($rules);
            demand(is_string($oldRules) && !str_starts_with($oldRules, $gate), 'Cannot read original web rules.');
            store($savedRules, $oldRules);
        }
        store($rules, $gate . $oldRules, $rulesMode & 0777);
        echo "Maintenance enabled. Confirm HTTP 503 externally and pause write jobs before continuing.\n";
        exit;
    }
    demand(is_string($oldRules) && file_get_contents($rules) === $gate . $oldRules, 'Enable maintenance or repair the maintenance rules first.');
    $blocked = "$state/incomplete";
    if ($mode === 'open' && count($argv) === 3) {
        demand(!is_file($blocked), 'An update did not finish. Resolve it before reopening the site.');
        store($rules, $oldRules, $rulesMode & 0777);
        demand(unlink($savedRules), 'Could not clear the maintenance record.');
        echo "Web rules restored. Run HTTPS health checks now.\n";
        exit;
    }

    $config = "$private/migration.php";
    $runtime = require "$private/config.php";
    demand(is_file($config), 'Private migration.php is required.');
    $operator = require $config;
    demand(is_array($runtime) && is_array($operator) && isset($runtime['GYM_DB_DSN'], $runtime['GYM_DB_USER'], $operator['GYM_DB_USER'])
        && $runtime['GYM_DB_DSN'] === ($operator['GYM_DB_DSN'] ?? null) && $runtime['GYM_DB_USER'] !== $operator['GYM_DB_USER'],
        'Runtime and migration configurations must use the same DSN and different database users.');
    $migrationEnv = ['GYM_CONFIG_FILE' => $config];
    $live = [
        'backend' => "$private/backend", 'assets' => "$web/assets", 'index.html' => "$web/index.html",
        'api.php' => "$web/api/index.php", 'vite.svg' => "$web/vite.svg", 'members.csv' => "$web/members-import-template.csv",
    ];
    $journal = "$state/last.json";
    if ($mode === 'rollback' && count($argv) === 3) {
        $last = is_file($journal) ? json_decode(file_get_contents($journal), true) : null;
        demand(is_array($last) && ($last['codeRollback'] ?? false), 'Code rollback is unavailable after a schema-changing update. Use the recovery procedure.');
        restorePaths($live, $last['previous']);
        runCommand([PHP_BINARY, "$private/backend/bin/migrate.php", 'verify'], $migrationEnv);
        demand(unlink($journal), 'Could not clear the rollback record.');
    } else {
        demand($mode === 'apply' && (count($argv) === 6 || (count($argv) === 7 && $argv[6] === '--migrate')),
            'Use apply ZIP SHA256 BACKUP [--migrate], rollback, or open.');
        demand(!is_file($blocked), 'Resolve the incomplete update before continuing.');
        $zip = realpath($argv[3]);
        $backup = realpath($argv[5]);
        demand($zip !== false && is_file($zip) && inside($zip, $private), 'Upload the ZIP to private storage first.');
        demand($backup !== false && is_file($backup) && inside($backup, $private)
            && filemtime($backup) >= filemtime($savedRules), 'Create a new encrypted backup in private storage after enabling maintenance.');
        runCommand(['/bin/bash', "$private/backup.sh", 'check', $backup], ['GYM_BACKUP_ENV' => "$private/backup.env"]);

        $release = "$state/release-" . bin2hex(random_bytes(8));
        demand(mkdir($release, 0700) && mkdir("$release/previous", 0700), 'Cannot create private release workspace.');
        unpackUpdate($zip, $argv[4], $release);
        $candidate = "$release/gym-private/backend";
        foreach (['vendor/autoload.php', 'src/database.php', 'bin/migrate.php', 'public/index.php'] as $required) {
            demand(is_file("$candidate/$required"), "Update is missing $required.");
        }
        $old = schemaFiles($live['backend']);
        $next = schemaFiles($candidate);
        demand(array_slice($next, 0, count($old), true) === $old, 'Updates may only append migrations. Existing migration files must match.');
        $changesSchema = $old !== $next;
        demand(!$changesSchema || isset($argv[6]), 'This update adds migrations. Review them and rerun with --migrate.');
        $public = "$release/public_html";
        $incoming = [
            'backend' => $candidate, 'assets' => "$public/assets", 'index.html' => "$public/index.html",
            'api.php' => "$public/api/index.php", 'vite.svg' => "$public/vite.svg", 'members.csv' => "$public/members-import-template.csv",
        ];
        foreach ($incoming as $file) {
            demand(file_exists($file), 'Update is missing a required public file or directory.');
        }
        // Public assets need to be traversable by the web server after moving out of the private workspace.
        demand(chmod($incoming['assets'], 0755), 'Cannot set permissions on public assets.');
        runCommand([PHP_BINARY, "$private/backend/bin/migrate.php", 'verify'], $migrationEnv);
        store($journal, json_encode(['codeRollback' => !$changesSchema, 'previous' => "$release/previous"], JSON_THROW_ON_ERROR));
        store($blocked, "$release\n");
        if ($changesSchema) {
            runCommand([PHP_BINARY, "$candidate/bin/migrate.php", 'apply'], $migrationEnv);
        }
        runCommand([PHP_BINARY, "$candidate/bin/migrate.php", 'verify'], $migrationEnv);
        replacePaths($live, $incoming, "$release/previous");
    }
    if (is_file($blocked)) {
        demand(unlink($blocked), 'Could not clear the incomplete update marker.');
    }
    echo "Code and schema ready. Run open, check HTTPS and keep the verified backup.\n";
} catch (UpdateFailure $error) {
    fwrite(STDERR, $error->getMessage() . PHP_EOL);
    exit(1);
} catch (Throwable) {
    fwrite(STDERR, "Update failed. Check the private paths, PHP CLI, ZIP extension and permissions.\n");
    exit(1);
}
