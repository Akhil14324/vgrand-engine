-- CreateTable
CREATE TABLE "AgentSettings" (
    "brandId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'semi',
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "dailyLimitUsd" DOUBLE PRECISION NOT NULL DEFAULT 2,
    "monthlyLimitUsd" DOUBLE PRECISION NOT NULL DEFAULT 30,
    "campaignLimitUsd" DOUBLE PRECISION NOT NULL DEFAULT 3,
    "disabledAgents" TEXT[],
    "authorizations" JSONB NOT NULL DEFAULT '{}',
    "agentConfig" JSONB NOT NULL DEFAULT '{}',
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentSettings_pkey" PRIMARY KEY ("brandId")
);

-- CreateTable
CREATE TABLE "AgentCampaign" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'semi',
    "status" TEXT NOT NULL DEFAULT 'planning',
    "pauseReason" TEXT,
    "selected" TEXT[],
    "reasons" JSONB NOT NULL DEFAULT '{}',
    "context" JSONB NOT NULL DEFAULT '{}',
    "budgetUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "spentUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "summary" TEXT,
    "requestKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AgentCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentTask" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "campaignId" TEXT,
    "agentId" TEXT NOT NULL,
    "key" TEXT,
    "title" TEXT NOT NULL,
    "instruction" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "dependsOn" TEXT[],
    "parentId" TEXT,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "phase" TEXT NOT NULL DEFAULT 'work',
    "state" JSONB NOT NULL DEFAULT '{}',
    "output" JSONB,
    "summary" TEXT,
    "error" TEXT,
    "waitingFor" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "lockedBy" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentMessage" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "campaignId" TEXT,
    "taskId" TEXT,
    "fromAgent" TEXT NOT NULL,
    "toAgent" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentApproval" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "campaignId" TEXT,
    "taskId" TEXT,
    "agentId" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "estimatedCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decidedBy" TEXT,
    "decisionNote" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentMemory" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "sourceAgent" TEXT,
    "campaignId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentMemory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentUsage" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "campaignId" TEXT,
    "taskId" TEXT,
    "agentId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "tokensIn" INTEGER NOT NULL DEFAULT 0,
    "tokensOut" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "cached" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentCache" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentCache_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentAudit" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "target" TEXT,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentCampaign_brandId_createdAt_idx" ON "AgentCampaign"("brandId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentCampaign_status_idx" ON "AgentCampaign"("status");

-- CreateIndex
CREATE UNIQUE INDEX "AgentCampaign_brandId_requestKey_key" ON "AgentCampaign"("brandId", "requestKey");

-- CreateIndex
CREATE INDEX "AgentTask_status_runAt_idx" ON "AgentTask"("status", "runAt");

-- CreateIndex
CREATE INDEX "AgentTask_campaignId_status_idx" ON "AgentTask"("campaignId", "status");

-- CreateIndex
CREATE INDEX "AgentTask_brandId_agentId_createdAt_idx" ON "AgentTask"("brandId", "agentId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "AgentTask_brandId_dedupeKey_key" ON "AgentTask"("brandId", "dedupeKey");

-- CreateIndex
CREATE INDEX "AgentMessage_brandId_createdAt_idx" ON "AgentMessage"("brandId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentMessage_campaignId_createdAt_idx" ON "AgentMessage"("campaignId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentApproval_brandId_status_createdAt_idx" ON "AgentApproval"("brandId", "status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentApproval_taskId_idx" ON "AgentApproval"("taskId");

-- CreateIndex
CREATE INDEX "AgentMemory_brandId_kind_updatedAt_idx" ON "AgentMemory"("brandId", "kind", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "AgentMemory_brandId_kind_key_key" ON "AgentMemory"("brandId", "kind", "key");

-- CreateIndex
CREATE INDEX "AgentUsage_brandId_createdAt_idx" ON "AgentUsage"("brandId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentUsage_campaignId_idx" ON "AgentUsage"("campaignId");

-- CreateIndex
CREATE INDEX "AgentCache_expiresAt_idx" ON "AgentCache"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgentCache_brandId_cacheKey_key" ON "AgentCache"("brandId", "cacheKey");

-- CreateIndex
CREATE INDEX "AgentAudit_brandId_createdAt_idx" ON "AgentAudit"("brandId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "AgentSettings" ADD CONSTRAINT "AgentSettings_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentCampaign" ADD CONSTRAINT "AgentCampaign_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "AgentCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentMessage" ADD CONSTRAINT "AgentMessage_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentMessage" ADD CONSTRAINT "AgentMessage_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "AgentCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentApproval" ADD CONSTRAINT "AgentApproval_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentApproval" ADD CONSTRAINT "AgentApproval_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "AgentCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentMemory" ADD CONSTRAINT "AgentMemory_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentUsage" ADD CONSTRAINT "AgentUsage_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentCache" ADD CONSTRAINT "AgentCache_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentAudit" ADD CONSTRAINT "AgentAudit_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
