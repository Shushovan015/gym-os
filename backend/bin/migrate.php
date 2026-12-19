<?php
declare(strict_types=1);

require __DIR__ . '/../src/database.php';
require __DIR__ . '/../src/GymSchema.php';
require __DIR__ . '/../src/MigrationRunner.php';

if (PHP_SAPI !== 'cli') exit(1);
$mode = $argv[1] ?? '';
if (!in_array($mode, ['install', 'apply', 'verify'], true) || $argc !== 2) {
    fwrite(STDERR, "Usage: php backend/bin/migrate.php install|apply|verify\n");
    exit(2);
}

$migration = null;
$connected = false;
set_exception_handler(static function (Throwable $error) use (&$migration, &$connected): never {
    if ($error instanceof PDOException) {
        $code = (int) ($error->errorInfo[1] ?? $error->getCode());
        $where = $migration === null ? '' : " while processing $migration";
        fwrite(STDERR, "Database operation failed$where (driver code $code). Check the private configuration, schema and migration grants.\n");
    } elseif ($connected && $error instanceof RuntimeException) {
        fwrite(STDERR, $error->getMessage() . PHP_EOL);
    } else {
        fwrite(STDERR, "Migration failed. Check the PHP CLI and private configuration.\n");
    }
    exit(1);
});

$db = database(getenv('GYM_CONFIG_FILE') ?: null);
$connected = true;
(new MigrationRunner($db))->run(dirname(__DIR__), $mode);
echo "Migration records, InnoDB tables and foreign keys verified.\n";
