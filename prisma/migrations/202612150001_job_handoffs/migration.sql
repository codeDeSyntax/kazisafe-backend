-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('open', 'claimed', 'completed', 'cancelled');

-- CreateTable
CREATE TABLE "JobListing" (
    "id" UUID NOT NULL,
    "posterId" UUID NOT NULL,
    "claimedById" UUID,
    "title" TEXT NOT NULL,
    "trade" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "clientName" TEXT NOT NULL DEFAULT '',
    "clientPhone" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "budget" TEXT NOT NULL DEFAULT '',
    "scheduledFor" TIMESTAMP(3),
    "status" "JobStatus" NOT NULL DEFAULT 'open',
    "claimedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobListing_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JobListing_status_createdAt_idx" ON "JobListing"("status", "createdAt");

-- CreateIndex
CREATE INDEX "JobListing_posterId_createdAt_idx" ON "JobListing"("posterId", "createdAt");

-- CreateIndex
CREATE INDEX "JobListing_claimedById_createdAt_idx" ON "JobListing"("claimedById", "createdAt");

-- AddForeignKey
ALTER TABLE "JobListing" ADD CONSTRAINT "JobListing_posterId_fkey" FOREIGN KEY ("posterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobListing" ADD CONSTRAINT "JobListing_claimedById_fkey" FOREIGN KEY ("claimedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Domain invariant: an artisan cannot claim their own listing.
ALTER TABLE "JobListing" ADD CONSTRAINT "JobListing_poster_not_claimer" CHECK ("claimedById" IS NULL OR "claimedById" <> "posterId");
