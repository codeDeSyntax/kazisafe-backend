-- Neon Auth identities are separate from application sessions and artisan profile data.
-- Do not create or modify Neon's managed neon_auth schema.
ALTER TABLE "User" ALTER COLUMN "phone" DROP NOT NULL;
ALTER TABLE "User" ALTER COLUMN "passwordHash" DROP NOT NULL;
ALTER TABLE "User" ALTER COLUMN "trade" SET DEFAULT '';
ALTER TABLE "User" ADD COLUMN "neonSubject" TEXT;
CREATE UNIQUE INDEX "User_neonSubject_key" ON "User"("neonSubject");

CREATE TABLE "OAuthAttempt" (
  "id" UUID NOT NULL,
  "challenge" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "stateHash" TEXT,
  "codeHash" TEXT,
  "codeExpiresAt" TIMESTAMP(3),
  "identity" JSONB,
  "consumedAt" TIMESTAMP(3),
  "linkUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OAuthAttempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OAuthAttempt_linkUserId_fkey" FOREIGN KEY ("linkUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "OAuthAttempt_codeHash_key" ON "OAuthAttempt"("codeHash");
CREATE INDEX "OAuthAttempt_expiresAt_idx" ON "OAuthAttempt"("expiresAt");
