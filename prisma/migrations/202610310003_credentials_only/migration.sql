BEGIN;

-- Never silently lock out an account that was created without a password.
-- Abort before cleanup if any such account needs a password migration first.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "User" WHERE "passwordHash" IS NULL) THEN
    RAISE EXCEPTION 'Credential migration requires a password for every existing account';
  END IF;
END $$;

ALTER TABLE "User" ALTER COLUMN "passwordHash" SET NOT NULL;
DROP TABLE "OAuthAttempt";
ALTER TABLE "User" DROP COLUMN "neonSubject";

COMMIT;
