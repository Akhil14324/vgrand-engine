-- CreateTable
CREATE TABLE "creator_strips" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "brandId" TEXT,
    "creatorName" TEXT NOT NULL DEFAULT '',
    "mediaKind" TEXT NOT NULL,
    "sourceName" TEXT NOT NULL DEFAULT '',
    "sourcePath" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "durationSec" DOUBLE PRECISION,
    "hasAudio" BOOLEAN NOT NULL DEFAULT false,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "renderCount" INTEGER NOT NULL DEFAULT 0,
    "previewPath" TEXT,
    "filePath" TEXT,
    "outputSizeBytes" INTEGER,
    "outputDurationSec" DOUBLE PRECISION,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "creator_strips_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "creator_strips_userId_createdAt_idx" ON "creator_strips"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "creator_strips" ADD CONSTRAINT "creator_strips_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creator_strips" ADD CONSTRAINT "creator_strips_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

