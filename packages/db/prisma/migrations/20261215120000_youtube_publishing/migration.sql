-- CreateTable
CREATE TABLE "youtube_channels" (
    "id" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "brandId" TEXT,
    "ytChannelId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "handle" TEXT,
    "thumbnailUrl" TEXT,
    "uploadsPlaylistId" TEXT,
    "subscriberCount" INTEGER,
    "hiddenSubscriberCount" BOOLEAN NOT NULL DEFAULT false,
    "viewCount" BIGINT,
    "videoCount" INTEGER,
    "statsAt" TIMESTAMP(3),
    "weekdayViews" DOUBLE PRECISION[],
    "analyticsAt" TIMESTAMP(3),
    "analyticsError" TEXT,
    "status" TEXT NOT NULL DEFAULT 'connected',
    "statusReason" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "autoPublish" BOOLEAN NOT NULL DEFAULT false,
    "requireApproval" BOOLEAN NOT NULL DEFAULT true,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "maxPerDay" INTEGER NOT NULL DEFAULT 1,
    "maxPerWeek" INTEGER NOT NULL DEFAULT 5,
    "minGapMinutes" INTEGER NOT NULL DEFAULT 240,
    "preferredDays" INTEGER[],
    "preferredTimes" TEXT[],
    "categories" TEXT[],
    "targetLocations" TEXT[],
    "languages" TEXT[],
    "dailySpendLimitUsd" DOUBLE PRECISION NOT NULL DEFAULT 2,
    "monthlySpendLimitUsd" DOUBLE PRECISION NOT NULL DEFAULT 30,
    "defaultPrivacy" TEXT NOT NULL DEFAULT 'public',
    "defaultCategoryId" TEXT NOT NULL DEFAULT '22',
    "madeForKids" BOOLEAN NOT NULL DEFAULT false,
    "aiDisclosure" BOOLEAN NOT NULL DEFAULT true,
    "defaultPlaylistId" TEXT,
    "schedulingMode" TEXT NOT NULL DEFAULT 'manual',
    "lastAutopilotAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "youtube_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "youtube_uploads" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "channelId" TEXT,
    "channelTitle" TEXT NOT NULL,
    "workspaceId" TEXT,
    "brandId" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'user',
    "source" TEXT NOT NULL,
    "sourceId" TEXT,
    "filePath" TEXT NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "durationSec" DOUBLE PRECISION,
    "width" INTEGER,
    "height" INTEGER,
    "thumbnailPath" TEXT,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[],
    "categoryId" TEXT NOT NULL DEFAULT '22',
    "privacy" TEXT NOT NULL DEFAULT 'public',
    "playlistIds" TEXT[],
    "madeForKids" BOOLEAN NOT NULL DEFAULT false,
    "containsSyntheticMedia" BOOLEAN NOT NULL DEFAULT false,
    "paidPromotion" BOOLEAN NOT NULL DEFAULT false,
    "notifySubscribers" BOOLEAN NOT NULL DEFAULT true,
    "defaultLanguage" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "scheduleMode" TEXT,
    "publishAt" TIMESTAMP(3),
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "uploadState" JSONB,
    "bytesSent" INTEGER NOT NULL DEFAULT 0,
    "youtubeVideoId" TEXT,
    "youtubeUrl" TEXT,
    "ytPrivacyStatus" TEXT,
    "ytUploadStatus" TEXT,
    "publishedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "warnings" TEXT[],
    "views" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "statsAt" TIMESTAMP(3),
    "aiCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "agentCampaignId" TEXT,
    "agentTaskId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "youtube_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "youtube_files" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "durationSec" DOUBLE PRECISION,
    "width" INTEGER,
    "height" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "youtube_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "youtube_events" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "uploadId" TEXT,
    "channelId" TEXT,
    "level" TEXT NOT NULL DEFAULT 'info',
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "youtube_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "youtube_quota_days" (
    "day" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "youtube_quota_days_pkey" PRIMARY KEY ("day")
);

-- CreateIndex
CREATE UNIQUE INDEX "youtube_channels_socialAccountId_key" ON "youtube_channels"("socialAccountId");

-- CreateIndex
CREATE INDEX "youtube_channels_userId_idx" ON "youtube_channels"("userId");

-- CreateIndex
CREATE INDEX "youtube_channels_workspaceId_idx" ON "youtube_channels"("workspaceId");

-- CreateIndex
CREATE INDEX "youtube_channels_ytChannelId_idx" ON "youtube_channels"("ytChannelId");

-- CreateIndex
CREATE UNIQUE INDEX "youtube_uploads_youtubeVideoId_key" ON "youtube_uploads"("youtubeVideoId");

-- CreateIndex
CREATE INDEX "youtube_uploads_userId_createdAt_idx" ON "youtube_uploads"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "youtube_uploads_channelId_status_publishAt_idx" ON "youtube_uploads"("channelId", "status", "publishAt");

-- CreateIndex
CREATE INDEX "youtube_uploads_status_publishAt_idx" ON "youtube_uploads"("status", "publishAt");

-- CreateIndex
CREATE INDEX "youtube_uploads_agentCampaignId_idx" ON "youtube_uploads"("agentCampaignId");

-- CreateIndex
CREATE INDEX "youtube_files_userId_createdAt_idx" ON "youtube_files"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "youtube_events_userId_createdAt_idx" ON "youtube_events"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "youtube_events_uploadId_createdAt_idx" ON "youtube_events"("uploadId", "createdAt");

-- AddForeignKey
ALTER TABLE "youtube_channels" ADD CONSTRAINT "youtube_channels_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "youtube_channels" ADD CONSTRAINT "youtube_channels_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "youtube_uploads" ADD CONSTRAINT "youtube_uploads_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "youtube_uploads" ADD CONSTRAINT "youtube_uploads_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "youtube_channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Duplicate prevention: one live upload of the same file per channel.
-- Cancelled and failed rows don't hold the file (a retry reuses the failed row).
CREATE UNIQUE INDEX "youtube_uploads_channel_content_live_key"
  ON "youtube_uploads" ("channelId", "contentHash")
  WHERE "status" NOT IN ('cancelled', 'failed');
