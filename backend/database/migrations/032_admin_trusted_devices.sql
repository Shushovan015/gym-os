-- Trusted browsers for TOTP MFA ("remember this browser" for 30 days).
-- The browser holds a random 256-bit token in a __Host- cookie; only its
-- SHA-256 hash is stored here, so a database leak does not reveal usable
-- tokens. The password is still required at every login; a trusted device
-- only skips the second-factor code step. Tokens rotate on each trusted
-- login; previous_token_hash stays valid for a short grace window so two
-- tabs signing in at once do not invalidate each other's cookie.
CREATE TABLE IF NOT EXISTS admin_trusted_devices (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    previous_token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    previous_valid_until DATETIME NULL,
    label VARCHAR(120) NOT NULL DEFAULT 'Unknown browser',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    UNIQUE INDEX admin_trusted_devices_token (token_hash),
    INDEX admin_trusted_devices_previous_token (previous_token_hash),
    INDEX admin_trusted_devices_account (account_id, expires_at),
    CONSTRAINT admin_trusted_devices_account_fk FOREIGN KEY (account_id)
        REFERENCES admin_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
