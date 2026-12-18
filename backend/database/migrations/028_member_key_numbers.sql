ALTER TABLE members
    ADD COLUMN key_no TINYINT UNSIGNED NULL,
    ADD CONSTRAINT members_key_no_unique UNIQUE (key_no),
    ADD CONSTRAINT members_key_no_range CHECK (key_no IS NULL OR key_no BETWEEN 1 AND 100);
