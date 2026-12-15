-- CreateTable
CREATE TABLE "PostingTracker" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "nudgeHour" INTEGER NOT NULL DEFAULT 18,
    "startedOn" TEXT NOT NULL,
    "lastNudgeOn" TEXT,
    "lastMissedOn" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PostingTracker_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PostingTracker_accountId_key" ON "PostingTracker"("accountId");

-- AddForeignKey
ALTER TABLE "PostingTracker" ADD CONSTRAINT "PostingTracker_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
