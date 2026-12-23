ALTER TABLE admin_settings
    ADD COLUMN IF NOT EXISTS cash_bill_number BIGINT NOT NULL DEFAULT 1 CHECK (cash_bill_number BETWEEN 1 AND 9007199254740991),
    ADD COLUMN IF NOT EXISTS mobile_banking_bill_number BIGINT NOT NULL DEFAULT 1 CHECK (mobile_banking_bill_number BETWEEN 1 AND 9007199254740991);

ALTER TABLE invoices
    ADD COLUMN IF NOT EXISTS bill_number_type VARCHAR(16) NULL;

ALTER TABLE invoices
    ADD CONSTRAINT invoices_bill_number_type_check CHECK (bill_number_type IS NULL OR bill_number_type IN ('cash', 'mobile_banking'));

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

ALTER TABLE invoices DROP INDEX invoice_number;

ALTER TABLE invoices
    ADD UNIQUE KEY invoices_bill_number_type_number_unique (bill_number_type, invoice_number);

ALTER TABLE invoice_payments
    MODIFY payment_method VARCHAR(16) NOT NULL CHECK (payment_method IN ('cash','mobile_banking','card','bank_transfer','digital_wallet','other'));

CREATE TABLE invoice_number_sequences_new (
    bill_number_type VARCHAR(16) PRIMARY KEY CHECK (bill_number_type IN ('cash', 'mobile_banking')),
    next_number BIGINT NOT NULL CHECK (next_number BETWEEN 1 AND 9007199254740992)
) ENGINE=InnoDB;

INSERT INTO invoice_number_sequences_new (bill_number_type, next_number)
SELECT 'cash', GREATEST(
    COALESCE((SELECT next_number FROM invoice_number_sequences WHERE id = 1), 1),
    (SELECT invoice_start_number FROM admin_settings WHERE id = 1),
    COALESCE((SELECT MAX(CAST(TRIM(invoice_number) AS UNSIGNED)) FROM invoices
        WHERE TRIM(invoice_number) REGEXP '^[0-9]{1,16}$'
        AND CAST(TRIM(invoice_number) AS UNSIGNED) <= 9007199254740991), 0) + 1
);

INSERT INTO invoice_number_sequences_new (bill_number_type, next_number)
SELECT 'mobile_banking', next_number FROM invoice_number_sequences_new WHERE bill_number_type = 'cash';

DROP TABLE invoice_number_sequences;

RENAME TABLE invoice_number_sequences_new TO invoice_number_sequences;

UPDATE admin_settings s
JOIN invoice_number_sequences c ON c.bill_number_type = 'cash'
JOIN invoice_number_sequences m ON m.bill_number_type = 'mobile_banking'
SET s.cash_bill_number = LEAST(c.next_number, 9007199254740991),
    s.mobile_banking_bill_number = LEAST(m.next_number, 9007199254740991),
    s.invoice_start_number = LEAST(c.next_number, 9007199254740991)
WHERE s.id = 1;
