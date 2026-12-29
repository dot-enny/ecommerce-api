BEGIN;

-- Display name shown in the storefront account menu, receipts and the back-office audit log.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS name VARCHAR(120) NOT NULL DEFAULT '';

COMMIT;
