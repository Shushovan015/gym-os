<?php
declare(strict_types=1);

// Fixture for backend/tests/migrations.integration.mjs. Operates only on
// the disposable gym_migration_test database named by GYM_DB_DSN.
require __DIR__ . '/../src/database.php';
require __DIR__ . '/../src/GymSchema.php';
require __DIR__ . '/../src/MigrationRunner.php';

if (PHP_SAPI !== 'cli') exit(1);
$dsn = (string) getenv('GYM_DB_DSN');
if (!preg_match('/^mysql:host=127\.0\.0\.1;port=\d+;dbname=gym_migration_test;charset=utf8mb4$/', $dsn)) {
    fwrite(STDERR, "Refusing to run against a non-test database.\n");
    exit(2);
}
$db = database();
$directory = __DIR__ . '/../database/migrations';
$action = $argv[1] ?? '';

function migrationFiles(string $directory): array
{
    $files = glob($directory . '/*.sql') ?: [];
    sort($files, SORT_STRING);
    return $files;
}

switch ($action) {
    case 'reset':
        $db->exec('SET FOREIGN_KEY_CHECKS = 0');
        $objects = $db->query("SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()")
            ->fetchAll(PDO::FETCH_ASSOC);
        foreach ($objects as $object) {
            $kind = $object['TABLE_TYPE'] === 'VIEW' ? 'VIEW' : 'TABLE';
            $db->exec("DROP {$kind} IF EXISTS `{$object['TABLE_NAME']}`");
        }
        $db->exec('SET FOREIGN_KEY_CHECKS = 1');
        break;

    case 'apply-upto':
        // Simulate an environment at an older migration level: execute
        // statements and record tracking exactly as MigrationRunner does,
        // without the final whole-schema verification (which expects the
        // newest tables).
        $upto = (int) ($argv[2] ?? 0);
        $db->exec('CREATE TABLE IF NOT EXISTS schema_migrations (
            version VARCHAR(255) PRIMARY KEY,
            checksum CHAR(64) NOT NULL,
            applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
        ) ENGINE=InnoDB');
        $lookup = $db->prepare('SELECT checksum FROM schema_migrations WHERE version = ?');
        $record = $db->prepare('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)');
        foreach (migrationFiles($directory) as $path) {
            if ((int) substr(basename($path), 0, 3) > $upto) continue;
            $sql = (string) file_get_contents($path);
            $checksum = hash('sha256', str_replace("\r\n", "\n", $sql));
            $lookup->execute([basename($path)]);
            if ($lookup->fetchColumn() !== false) continue;
            foreach (MigrationRunner::splitStatements($sql) as $statement) $db->exec($statement);
            $record->execute([basename($path), $checksum]);
        }
        break;

    case 'partial030':
        // Execute only the first N statements of migration 030, then stop
        // without recording it: a crash mid-migration.
        $count = (int) ($argv[2] ?? 0);
        $sql = (string) file_get_contents($directory . '/030_separate_cash_mobile_bill_numbering.sql');
        foreach (array_slice(MigrationRunner::splitStatements($sql), 0, $count) as $statement) {
            $db->exec($statement);
        }
        break;

    case 'drop-sequences':
        // Simulate the old 030 file dying between DROP and RENAME.
        $db->exec('DROP TABLE invoice_number_sequences');
        break;

    case 'incomplete-new':
        // Simulate recovery from an interrupted older run: the old table
        // is gone and the replacement holds only a stale cash row.
        $db->exec('DROP TABLE invoice_number_sequences');
        $db->exec('CREATE TABLE invoice_number_sequences_new (
            bill_number_type VARCHAR(16) PRIMARY KEY CHECK (bill_number_type IN (\'cash\', \'mobile_banking\')),
            next_number BIGINT NOT NULL CHECK (next_number BETWEEN 1 AND 9007199254740992)
        ) ENGINE=InnoDB');
        $db->exec("INSERT INTO invoice_number_sequences_new VALUES ('cash', 1)");
        break;

    case 'incomplete-sequences':
        // Simulate a completed swap whose table is missing the mobile row.
        $db->exec("DELETE FROM invoice_number_sequences WHERE bill_number_type = 'mobile_banking'");
        break;

    case 'wrong-shape-sequences':
        // A sequence table that cannot be healed automatically: retry
        // must fail loudly and leave migration 030 unrecorded.
        $db->exec('DROP TABLE invoice_number_sequences');
        $db->exec('CREATE TABLE invoice_number_sequences (unexpected INT) ENGINE=InnoDB');
        break;

    case 'seed-029':
        $actor = '00000000-0000-4000-8000-000000000001';
        $db->exec('UPDATE admin_settings SET invoice_start_number = 1000 WHERE id = 1');
        $db->exec('UPDATE invoice_number_sequences SET next_number = 1003 WHERE id = 1');
        $invoice = $db->prepare('INSERT INTO invoices (invoice_number, customer_name, billing_date, created_by) VALUES (?, ?, ?, ?)');
        foreach (['1001', '1002', '1003', '1004', 'GYM-9'] as $number) {
            $invoice->execute([$number, 'Migration Fixture', '2026-12-01', $actor]);
        }
        $ids = $db->query('SELECT id, invoice_number FROM invoices')->fetchAll(PDO::FETCH_KEY_PAIR);
        $byNumber = array_flip($ids);
        $payment = $db->prepare('INSERT INTO invoice_payments (invoice_id, amount_minor, payment_method, payment_date, received_by) VALUES (?, 10000, ?, ?, ?)');
        $payment->execute([$byNumber['1001'], 'cash', '2026-12-01', $actor]);
        $payment->execute([$byNumber['1002'], 'card', '2026-12-01', $actor]);
        $payment->execute([$byNumber['1003'], 'cash', '2026-12-01', $actor]);
        $payment->execute([$byNumber['1003'], 'card', '2026-12-01', $actor]);
        break;

    case 'state':
        $state = [];
        $state['tracking'] = $db->query('SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version')
            ->fetchAll(PDO::FETCH_ASSOC);
        $state['tables'] = $db->query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME")
            ->fetchAll(PDO::FETCH_COLUMN);
        $hasColumn = static function (string $table, string $column) use ($db): bool {
            $query = $db->prepare('SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?');
            $query->execute([$table, $column]);
            return (int) $query->fetchColumn() > 0;
        };
        $state['columns'] = [
            'admin_settings.cash_bill_number' => $hasColumn('admin_settings', 'cash_bill_number'),
            'admin_settings.mobile_banking_bill_number' => $hasColumn('admin_settings', 'mobile_banking_bill_number'),
            'invoices.bill_number_type' => $hasColumn('invoices', 'bill_number_type'),
            'admin_accounts.totp_secret' => $hasColumn('admin_accounts', 'totp_secret'),
            'admin_accounts.totp_enabled' => $hasColumn('admin_accounts', 'totp_enabled'),
        ];
        if ($state['columns']['invoices.bill_number_type']) {
            $state['invoiceTypes'] = $db->query('SELECT invoice_number, bill_number_type FROM invoices ORDER BY id')
                ->fetchAll(PDO::FETCH_KEY_PAIR);
        }
        $state['indexes'] = $db->query("SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'invoices' ORDER BY INDEX_NAME")
            ->fetchAll(PDO::FETCH_COLUMN);
        if (in_array('invoice_number_sequences', $state['tables'], true)
            && $hasColumn('invoice_number_sequences', 'bill_number_type')) {
            $state['sequences'] = $db->query('SELECT bill_number_type, next_number FROM invoice_number_sequences ORDER BY bill_number_type')
                ->fetchAll(PDO::FETCH_KEY_PAIR);
        }
        if ($state['columns']['admin_settings.cash_bill_number']) {
            $state['settings'] = $db->query('SELECT invoice_start_number, cash_bill_number, mobile_banking_bill_number FROM admin_settings WHERE id = 1')
                ->fetch(PDO::FETCH_ASSOC);
        }
        echo json_encode($state, JSON_THROW_ON_ERROR), "\n";
        break;

    default:
        fwrite(STDERR, "Usage: migration-fixture.php reset|apply-upto N|partial030 N|drop-sequences|incomplete-new|incomplete-sequences|wrong-shape-sequences|seed-029|state\n");
        exit(2);
}
