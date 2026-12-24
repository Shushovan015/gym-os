<?php
declare(strict_types=1);

final class MigrationRunner
{
    private const FOREIGN_KEYS = [
        'admin_recovery_codes.account_id' => 'admin_accounts.id',
        'admin_trusted_devices.account_id' => 'admin_accounts.id',
        'attendance_records.member_ref' => 'members.id',
        'member_status_history.member_id' => 'members.id',
        'invoices.member_ref' => 'members.id',
        'invoice_payments.invoice_id' => 'invoices.id',
        'pg_import_invoice_holds.invoice_id' => 'invoices.id',
        'historical_documents.member_id' => 'members.id',
        'historical_documents.invoice_id' => 'invoices.id',
        'invoice_payments.reverses_payment_id' => 'invoice_payments.id',
        'membership_fees.member_id' => 'members.id',
        'membership_fees.invoice_id' => 'invoices.id',
        'invoice_items.invoice_id' => 'invoices.id',
        'membership_payment_allocations.payment_id' => 'invoice_payments.id',
        'membership_payment_allocations.fee_id' => 'membership_fees.id',
        'membership_payment_allocations.invoice_item_id' => 'invoice_items.id',
        'membership_payment_requests.payment_id' => 'invoice_payments.id',
        'payment_audit_events.payment_id' => 'invoice_payments.id',
        'payment_audit_events.member_id' => 'members.id',
        'shop_items.supplier_id' => 'inventory_suppliers.id',
        'invoice_items.product_id' => 'shop_items.id',
        'invoice_items.variant_id' => 'inventory_product_variants.id',
        'inventory_product_variants.product_id' => 'shop_items.id',
        'stock_movements.variant_id' => 'inventory_product_variants.id',
        'stock_movements.invoice_id' => 'invoices.id',
        'stock_movements.supplier_id' => 'inventory_suppliers.id',
        'product_invoice_requests.invoice_id' => 'invoices.id',
        'bill_email_attempts.invoice_id' => 'invoices.id',
        'invoice_balance_payment_requests.payment_id' => 'invoice_payments.id',
        'legacy_sql_evidence.member_id' => 'members.id',
        'legacy_sql_evidence.invoice_id' => 'invoices.id',
    ];

    public function __construct(private PDO $db, private ?array $tables = null)
    {
    }

    public static function tablesFromFile(string $file): array
    {
        $source = file_get_contents($file);
        if (!is_string($source) || !preg_match('/public\s+const\s+TABLES\s*=\s*\[(.*?)\];/s', $source, $match)) {
            throw new RuntimeException('Candidate schema table list is invalid.');
        }
        preg_match_all("/'([a-zA-Z0-9_]+)'/", $match[1], $values);
        $remainder = preg_replace("/'[a-zA-Z0-9_]+'|[\s,]/", '', $match[1]);
        if ($remainder !== '' || $values[1] === [] || count($values[1]) !== count(array_unique($values[1]))) {
            throw new RuntimeException('Candidate schema table list is invalid.');
        }
        return $values[1];
    }

    public function run(string $backend, string $mode): void
    {
        if (!in_array($mode, ['install', 'apply', 'verify'], true)) {
            throw new InvalidArgumentException('Unsupported migration mode.');
        }
        $directory = realpath($backend . '/database/migrations');
        if ($directory === false || !is_dir($directory)) {
            throw new RuntimeException('Migration directory is unavailable.');
        }
        $lockName = 'gym-schema-' . md5((string) $this->db->query('SELECT DATABASE()')->fetchColumn());
        $lock = $this->db->prepare('SELECT GET_LOCK(?, 10)');
        $lock->execute([$lockName]);
        if ((int) $lock->fetchColumn() !== 1) throw new RuntimeException('Could not lock the schema.');

        try {
            if ($mode === 'install') {
                $hasObjects = $this->db->query('SELECT (
                    EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE())
                    OR EXISTS (SELECT 1 FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE())
                    OR EXISTS (SELECT 1 FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE())
                )')->fetchColumn();
                if ((int) $hasObjects !== 0) {
                    throw new RuntimeException('Install requires a new empty database. Existing database objects were left unchanged.');
                }
            }
            if ($mode !== 'verify') {
                $this->db->exec('CREATE TABLE IF NOT EXISTS schema_migrations (
                    version VARCHAR(255) PRIMARY KEY,
                    checksum CHAR(64) NOT NULL,
                    applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
                ) ENGINE=InnoDB');
            }

            $lookup = $this->db->prepare('SELECT checksum FROM schema_migrations WHERE version = ?');
            $record = $this->db->prepare('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)');
            $files = glob($directory . '/*.sql') ?: [];
            sort($files, SORT_STRING);
            foreach ($files as $path) {
                if (!preg_match('/^\d{3}_[a-z0-9_-]+\.sql$/D', basename($path))) {
                    throw new RuntimeException('Unexpected migration filename.');
                }
                $version = basename($path);
                $sql = file_get_contents($path);
                if (!is_string($sql)) throw new RuntimeException('Could not read ' . $version);
                $checksum = hash('sha256', str_replace("\r\n", "\n", $sql));
                $lookup->execute([$version]);
                $known = $lookup->fetchColumn();
                if ($known !== false && !hash_equals((string) $known, $checksum)) {
                    throw new RuntimeException('Migration checksum differs for ' . $version);
                }
                if ($known !== false) continue;
                if ($mode === 'verify') throw new RuntimeException('Pending migration ' . $version);
                foreach (explode(';', $sql) as $statement) {
                    if (trim($statement) !== '') $this->db->exec($statement);
                }
                $record->execute([$version, $checksum]);
            }
            if ($files === []) throw new RuntimeException('No migrations found.');
            $this->verifySchema();
        } finally {
            $release = $this->db->prepare('SELECT RELEASE_LOCK(?)');
            $release->execute([$lockName]);
        }
    }

    public function verifySchema(): void
    {
        $tables = $this->tables ?? GymSchema::TABLES;
        $engine = $this->db->prepare('SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?');
        foreach ($tables as $table) {
            $engine->execute([$table]);
            if ($engine->fetchColumn() !== 'InnoDB') throw new RuntimeException("InnoDB table missing or invalid: $table");
        }
        $foreignKeys = $this->db->query("SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME), CONCAT(REFERENCED_TABLE_NAME, '.', REFERENCED_COLUMN_NAME)
            FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL")
            ->fetchAll(PDO::FETCH_KEY_PAIR);
        foreach (self::FOREIGN_KEYS as $source => $target) {
            if (($foreignKeys[$source] ?? null) !== $target) throw new RuntimeException("Foreign key is missing: $source to $target");
        }
    }
}
