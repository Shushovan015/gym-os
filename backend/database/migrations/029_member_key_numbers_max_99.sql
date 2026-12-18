UPDATE members SET key_no = NULL WHERE key_no > 99;
ALTER TABLE members DROP CONSTRAINT members_key_no_range;
ALTER TABLE members ADD CONSTRAINT members_key_no_range CHECK (key_no IS NULL OR key_no BETWEEN 1 AND 99);
