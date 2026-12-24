-- Separate Cash and Mobile Banking bill number sequences.
-- Retry safety: MariaDB DDL implicit-commits, so this file may be
-- re-executed from the top after a partial failure. Every statement is
-- therefore guarded or idempotent, and the sequence table swap uses one
-- atomic multi-table RENAME so invoice_number_sequences never ceases to
-- exist. Conditional DDL goes through PREPARE because MariaDB has no
-- IF NOT EXISTS form for ADD CONSTRAINT.
ALTER TABLE admin_settings
    ADD COLUMN IF NOT EXISTS cash_bill_number BIGINT NOT NULL DEFAULT 1 CHECK (cash_bill_number BETWEEN 1 AND 9007199254740991),
    ADD COLUMN IF NOT EXISTS mobile_banking_bill_number BIGINT NOT NULL DEFAULT 1 CHECK (mobile_banking_bill_number BETWEEN 1 AND 9007199254740991);

ALTER TABLE invoices
    ADD COLUMN IF NOT EXISTS bill_number_type VARCHAR(16) NULL;

SET @gym_030_sql := IF(
    (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoices'
        AND CONSTRAINT_NAME = 'invoices_bill_number_type_check') = 0,
    'ALTER TABLE invoices ADD CONSTRAINT invoices_bill_number_type_check CHECK (bill_number_type IS NULL OR bill_number_type IN (''cash'', ''mobile_banking''))',
    'DO 1');
PREPARE gym_030_stmt FROM @gym_030_sql;
EXECUTE gym_030_stmt;
DEALLOCATE PREPARE gym_030_stmt;

UPDATE invoices i
SET i.bill_number_type = CASE
    WHEN EXISTS (SELECT 1 FROM invoice_payments p WHERE p.invoice_id = i.id AND p.is_reversal = 0 AND p.payment_method = 'cash')
        AND NOT EXISTS (SELECT 1 FROM invoice_payments p WHERE p.invoice_id = i.id AND p.is_reversal = 0 AND p.payment_method <> 'cash')
        THEN 'cash'
    WHEN EXISTS (SELECT 1 FROM invoice_payments p WHERE p.invoice_id = i.id AND p.is_reversal = 0 AND p.payment_method <> 'cash')
        AND NOT EXISTS (SELECT 1 FROM invoice_payments p WHERE p.invoice_id = i.id AND p.is_reversal = 0 AND p.payment_method = 'cash')
        THEN 'mobile_banking'
    ELSE NULL
END
WHERE i.bill_number_type IS NULL;

ALTER TABLE invoices DROP INDEX IF EXISTS invoice_number;

ALTER TABLE invoices
    ADD UNIQUE INDEX IF NOT EXISTS invoices_bill_number_type_number_unique (bill_number_type, invoice_number);

ALTER TABLE invoice_payments
    MODIFY payment_method VARCHAR(16) NOT NULL CHECK (payment_method IN ('cash','mobile_banking','card','bank_transfer','digital_wallet','other'));

-- Recover from an interrupted swap by an older version of this file,
-- which dropped the old table before renaming the new one into place.
SET @gym_030_sql := IF(
    (SELECT COUNT(*) FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'invoice_number_sequences') = 0
    AND (SELECT COUNT(*) FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'invoice_number_sequences_new') = 1,
    'RENAME TABLE invoice_number_sequences_new TO invoice_number_sequences',
    'DO 1');
PREPARE gym_030_stmt FROM @gym_030_sql;
EXECUTE gym_030_stmt;
DEALLOCATE PREPARE gym_030_stmt;

-- The replacement table is only built while the pre-030 shape (with an
-- id column) is still in place. After a completed swap this is 0 and
-- the build steps below are skipped on retry.
SET @gym_030_old_shape := (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'invoice_number_sequences'
    AND COLUMN_NAME = 'id');

SET @gym_030_sql := IF(@gym_030_old_shape > 0,
    'CREATE TABLE IF NOT EXISTS invoice_number_sequences_new (
        bill_number_type VARCHAR(16) PRIMARY KEY CHECK (bill_number_type IN (''cash'', ''mobile_banking'')),
        next_number BIGINT NOT NULL CHECK (next_number BETWEEN 1 AND 9007199254740992)
    ) ENGINE=InnoDB',
    'DO 1');
PREPARE gym_030_stmt FROM @gym_030_sql;
EXECUTE gym_030_stmt;
DEALLOCATE PREPARE gym_030_stmt;

SET @gym_030_sql := IF(@gym_030_old_shape > 0,
    'INSERT INTO invoice_number_sequences_new (bill_number_type, next_number)
    SELECT ''cash'', GREATEST(
        COALESCE((SELECT next_number FROM invoice_number_sequences WHERE id = 1), 1),
        (SELECT invoice_start_number FROM admin_settings WHERE id = 1),
        COALESCE((SELECT MAX(CAST(TRIM(invoice_number) AS UNSIGNED)) FROM invoices
            WHERE TRIM(invoice_number) REGEXP ''^[0-9]{1,16}$''
            AND CAST(TRIM(invoice_number) AS UNSIGNED) <= 9007199254740991), 0) + 1
    )
    ON DUPLICATE KEY UPDATE next_number = GREATEST(invoice_number_sequences_new.next_number, VALUES(next_number))',
    'DO 1');
PREPARE gym_030_stmt FROM @gym_030_sql;
EXECUTE gym_030_stmt;
DEALLOCATE PREPARE gym_030_stmt;

SET @gym_030_sql := IF(@gym_030_old_shape > 0,
    'INSERT IGNORE INTO invoice_number_sequences_new (bill_number_type, next_number)
    SELECT ''mobile_banking'', next_number FROM invoice_number_sequences_new WHERE bill_number_type = ''cash''',
    'DO 1');
PREPARE gym_030_stmt FROM @gym_030_sql;
EXECUTE gym_030_stmt;
DEALLOCATE PREPARE gym_030_stmt;

SET @gym_030_sql := IF(@gym_030_old_shape > 0,
    'UPDATE invoice_number_sequences_new m
    JOIN invoice_number_sequences_new c ON c.bill_number_type = ''cash''
    SET m.next_number = GREATEST(m.next_number, c.next_number)
    WHERE m.bill_number_type = ''mobile_banking''',
    'DO 1');
PREPARE gym_030_stmt FROM @gym_030_sql;
EXECUTE gym_030_stmt;
DEALLOCATE PREPARE gym_030_stmt;

-- One atomic rename: the sequence table exists under its real name at
-- every instant, before, during and after the swap.
SET @gym_030_sql := IF(@gym_030_old_shape > 0,
    'RENAME TABLE invoice_number_sequences TO invoice_number_sequences_old,
        invoice_number_sequences_new TO invoice_number_sequences',
    'DO 1');
PREPARE gym_030_stmt FROM @gym_030_sql;
EXECUTE gym_030_stmt;
DEALLOCATE PREPARE gym_030_stmt;

DROP TABLE IF EXISTS invoice_number_sequences_old;

-- Heal an incomplete sequence table. This covers recovery paths where
-- the table now in place came from an interrupted or older run and is
-- missing a row (for example only the cash row was built before a
-- crash): the build steps above are skipped once the old shape is gone,
-- so without this the migration could be recorded as successful with a
-- missing sequence. Values only ever move up to the same floors used by
-- the build steps, never down.
INSERT INTO invoice_number_sequences (bill_number_type, next_number)
SELECT 'cash', GREATEST(
    COALESCE((SELECT invoice_start_number FROM admin_settings WHERE id = 1), 1),
    COALESCE((SELECT MAX(CAST(TRIM(invoice_number) AS UNSIGNED)) FROM invoices
        WHERE TRIM(invoice_number) REGEXP '^[0-9]{1,16}$'
        AND CAST(TRIM(invoice_number) AS UNSIGNED) <= 9007199254740991), 0) + 1
)
ON DUPLICATE KEY UPDATE next_number = GREATEST(invoice_number_sequences.next_number, VALUES(next_number));

INSERT IGNORE INTO invoice_number_sequences (bill_number_type, next_number)
SELECT 'mobile_banking', next_number FROM invoice_number_sequences WHERE bill_number_type = 'cash';

UPDATE invoice_number_sequences m
JOIN invoice_number_sequences c ON c.bill_number_type = 'cash'
SET m.next_number = GREATEST(m.next_number, c.next_number)
WHERE m.bill_number_type = 'mobile_banking';

-- Verify before this migration can be recorded: both sequence rows must
-- exist with sane values and the settings row must be present for the
-- sync below. If anything is still incomplete, fail loudly (the
-- prepared statement references a missing table) so the migration is
-- not recorded and a retry or manual repair is required, instead of
-- silently reporting success with a broken sequence table.
SET @gym_030_sql := IF(
    (SELECT COUNT(*) FROM invoice_number_sequences
        WHERE bill_number_type IN ('cash', 'mobile_banking')
        AND next_number BETWEEN 1 AND 9007199254740992) = 2
    AND (SELECT COUNT(*) FROM admin_settings WHERE id = 1) = 1,
    'DO 1',
    'SELECT * FROM gym_030_incomplete_bill_number_sequences');
PREPARE gym_030_stmt FROM @gym_030_sql;
EXECUTE gym_030_stmt;
DEALLOCATE PREPARE gym_030_stmt;

UPDATE admin_settings s
JOIN invoice_number_sequences c ON c.bill_number_type = 'cash'
JOIN invoice_number_sequences m ON m.bill_number_type = 'mobile_banking'
SET s.cash_bill_number = LEAST(c.next_number, 9007199254740991),
    s.mobile_banking_bill_number = LEAST(m.next_number, 9007199254740991),
    s.invoice_start_number = LEAST(c.next_number, 9007199254740991)
WHERE s.id = 1;
