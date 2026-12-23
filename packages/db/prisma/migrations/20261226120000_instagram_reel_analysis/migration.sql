-- CreateTable
CREATE TABLE "IgReelAnalysis" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "source" TEXT,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "activeKey" TEXT,
    "model" TEXT NOT NULL,
    "result" JSONB,
    "reasons" JSONB,
    "measured" JSONB,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "estimateUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "IgReelAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IgReelAnalysis_activeKey_key" ON "IgReelAnalysis"("activeKey");

-- CreateIndex
CREATE INDEX "IgReelAnalysis_scopeKey_mediaId_createdAt_idx" ON "IgReelAnalysis"("scopeKey", "mediaId", "createdAt");

-- CreateIndex
CREATE INDEX "IgReelAnalysis_scopeKey_createdAt_idx" ON "IgReelAnalysis"("scopeKey", "createdAt");

