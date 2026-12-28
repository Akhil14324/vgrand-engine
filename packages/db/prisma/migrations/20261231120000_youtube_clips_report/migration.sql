-- What-works snapshots and creator clips for YouTube. Adds three tables only.
-- CreateTable
CREATE TABLE "youtube_video_snapshots" (
    "uploadId" TEXT NOT NULL,
    "age" TEXT NOT NULL,
    "views" INTEGER NOT NULL,
    "likes" INTEGER,
    "comments" INTEGER,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "youtube_video_snapshots_pkey" PRIMARY KEY ("uploadId","age")
);

-- CreateTable
CREATE TABLE "youtube_clip_links" (
    "channelId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "youtube_clip_links_pkey" PRIMARY KEY ("channelId")
);

-- CreateTable
CREATE TABLE "youtube_clips" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "creatorName" TEXT NOT NULL,
    "creatorHandle" TEXT NOT NULL,
    "consentText" TEXT NOT NULL,
    "consentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sourceFile" TEXT NOT NULL,
    "reactionFile" TEXT,
    "outputFile" TEXT,
    "sizeBytes" INTEGER NOT NULL,
    "durationSec" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'received',
    "settings" JSONB,
    "uploadId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "youtube_clips_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "youtube_clip_links_token_key" ON "youtube_clip_links"("token");

-- CreateIndex
CREATE INDEX "youtube_clips_channelId_createdAt_idx" ON "youtube_clips"("channelId", "createdAt");

-- CreateIndex
CREATE INDEX "youtube_clips_userId_idx" ON "youtube_clips"("userId");

-- AddForeignKey
ALTER TABLE "youtube_video_snapshots" ADD CONSTRAINT "youtube_video_snapshots_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "youtube_uploads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "youtube_clip_links" ADD CONSTRAINT "youtube_clip_links_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "youtube_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "youtube_clips" ADD CONSTRAINT "youtube_clips_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "youtube_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

