-- TOTP multi-factor authentication for admin accounts (RFC 6238).
-- totp_secret is the base32 shared secret; it is stored as-is because the
-- codebase has no application-level encryption helper or key management.
-- Database read access therefore bypasses MFA, so keep remote MariaDB
-- access disabled and backups encrypted (see PRODUCTION-SECURITY-CHECKLIST).
-- Recovery codes are stored only as SHA-256 hashes and are single-use.
ALTER TABLE admin_accounts
    ADD COLUMN IF NOT EXISTS totp_secret VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS totp_pending_secret VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN IF NOT EXISTS totp_enabled TINYINT(1) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS totp_last_counter BIGINT UNSIGNED NULL;

CREATE TABLE IF NOT EXISTS admin_recovery_codes (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    code_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    used_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX admin_recovery_codes_account_unused (account_id, used_at),
    CONSTRAINT admin_recovery_codes_account_fk FOREIGN KEY (account_id)
        REFERENCES admin_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
