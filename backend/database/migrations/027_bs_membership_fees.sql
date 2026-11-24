ALTER TABLE members ADD COLUMN IF NOT EXISTS fee_schedule_due DATE NULL;
ALTER TABLE members ADD COLUMN IF NOT EXISTS fee_schedule_start DATE NULL;
ALTER TABLE membership_fees ADD COLUMN IF NOT EXISTS billing_period_bs CHAR(7) CHARACTER SET ascii COLLATE ascii_bin NULL;
ALTER TABLE membership_fees ADD COLUMN IF NOT EXISTS billing_period_end DATE NULL;
CREATE UNIQUE INDEX IF NOT EXISTS membership_fees_member_bs ON membership_fees (member_id, billing_period_bs);
