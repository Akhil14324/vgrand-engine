-- Daily videos: a plan per YouTube channel and the videos made from it. Adds two tables only.
-- CreateTable
CREATE TABLE "youtube_daily_plans" (
    "channelId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "niche" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "region" TEXT NOT NULL DEFAULT 'IN',
    "durationSec" INTEGER NOT NULL DEFAULT 30,
    "voiceProvider" TEXT NOT NULL DEFAULT 'auto',
    "allowAiImages" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "youtube_daily_plans_pkey" PRIMARY KEY ("channelId")
);

-- CreateTable
CREATE TABLE "youtube_daily_videos" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'planned',
    "slotAt" TIMESTAMP(3) NOT NULL,
    "niche" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "brief" JSONB,
    "sources" JSONB NOT NULL DEFAULT '[]',
    "reelId" TEXT,
    "uploadId" TEXT,
    "error" TEXT,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "youtube_daily_videos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "youtube_daily_videos_status_idx" ON "youtube_daily_videos"("status");

-- CreateIndex
CREATE INDEX "youtube_daily_videos_channelId_createdAt_idx" ON "youtube_daily_videos"("channelId", "createdAt");

-- CreateIndex
CREATE INDEX "youtube_daily_videos_niche_region_createdAt_idx" ON "youtube_daily_videos"("niche", "region", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "youtube_daily_videos_channelId_slotAt_key" ON "youtube_daily_videos"("channelId", "slotAt");

-- AddForeignKey
ALTER TABLE "youtube_daily_plans" ADD CONSTRAINT "youtube_daily_plans_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "youtube_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "youtube_daily_videos" ADD CONSTRAINT "youtube_daily_videos_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "youtube_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

