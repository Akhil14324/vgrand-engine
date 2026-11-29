-- AlterTable
ALTER TABLE "WhatsappNumber" ADD COLUMN     "alertCursor" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "alertTemplate" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "brokerPhones" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "followUpMinutes" INTEGER NOT NULL DEFAULT 15;

-- AlterTable
ALTER TABLE "WhatsappContact" ADD COLUMN     "alertedAt" TIMESTAMP(3),
ADD COLUMN     "brokerPhone" TEXT,
ADD COLUMN     "followUpAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "MarketingMessage" ADD COLUMN     "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "IgSnapshot" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "own" BOOLEAN NOT NULL,
    "mediaId" TEXT NOT NULL,
    "permalink" TEXT,
    "caption" TEXT NOT NULL DEFAULT '',
    "isReel" BOOLEAN NOT NULL,
    "postedAt" TIMESTAMP(3),
    "kind" TEXT NOT NULL,
    "ageHours" DOUBLE PRECISION NOT NULL,
    "followers" INTEGER,
    "reach" INTEGER,
    "views" INTEGER,
    "saves" INTEGER,
    "shares" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IgSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IgSnapshot_scopeKey_own_isReel_idx" ON "IgSnapshot"("scopeKey", "own", "isReel");

-- CreateIndex
CREATE UNIQUE INDEX "IgSnapshot_scopeKey_mediaId_kind_key" ON "IgSnapshot"("scopeKey", "mediaId", "kind");

