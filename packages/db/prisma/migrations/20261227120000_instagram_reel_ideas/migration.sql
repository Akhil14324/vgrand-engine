-- CreateTable
CREATE TABLE "IgReelIdea" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "status" TEXT NOT NULL DEFAULT 'suggested',
    "content" JSONB NOT NULL,
    "evidence" JSONB NOT NULL,
    "model" TEXT NOT NULL,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IgReelIdea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IgIdeaRun" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ideaId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "activeKey" TEXT,
    "model" TEXT NOT NULL,
    "request" JSONB NOT NULL,
    "evidenceHash" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "estimateUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "message" TEXT,
    "startedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "IgIdeaRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IgReelIdea_scopeKey_brandId_createdAt_idx" ON "IgReelIdea"("scopeKey", "brandId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IgIdeaRun_activeKey_key" ON "IgIdeaRun"("activeKey");

-- CreateIndex
CREATE INDEX "IgIdeaRun_scopeKey_brandId_createdAt_idx" ON "IgIdeaRun"("scopeKey", "brandId", "createdAt");

-- CreateIndex
CREATE INDEX "IgIdeaRun_scopeKey_createdAt_idx" ON "IgIdeaRun"("scopeKey", "createdAt");

