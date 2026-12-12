
-- AlterTable
ALTER TABLE "AgentSettings" ADD COLUMN     "memoryMode" TEXT NOT NULL DEFAULT 'hybrid',
ADD COLUMN     "memoryPolicy" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "AgentMemory" ADD COLUMN     "agentId" TEXT,
ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedBy" TEXT,
ADD COLUMN     "assigned" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "category" TEXT NOT NULL DEFAULT 'business_info',
ADD COLUMN     "conflictReason" TEXT,
ADD COLUMN     "conflictWith" TEXT,
ADD COLUMN     "contentHash" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "denied" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "embedding" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[],
ADD COLUMN     "embeddingModel" TEXT,
ADD COLUMN     "enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "expiresAt" TIMESTAMP(3),
ADD COLUMN     "lastUsedAt" TIMESTAMP(3),
ADD COLUMN     "pinned" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "proposalFor" TEXT,
ADD COLUMN     "scope" TEXT NOT NULL DEFAULT 'business',
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'agent',
ADD COLUMN     "sourceRef" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'active',
ADD COLUMN     "summary" TEXT,
ADD COLUMN     "updatedBy" TEXT,
ADD COLUMN     "useCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "AgentMemoryVersion" (
    "id" TEXT NOT NULL,
    "memoryId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "changeType" TEXT NOT NULL,
    "changedBy" TEXT,
    "changedByType" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentMemoryVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentMemoryUse" (
    "id" TEXT NOT NULL,
    "memoryId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "taskId" TEXT,
    "agentId" TEXT NOT NULL,
    "campaignId" TEXT,
    "score" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentMemoryUse_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentMemoryVersion_brandId_createdAt_idx" ON "AgentMemoryVersion"("brandId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "AgentMemoryVersion_memoryId_version_key" ON "AgentMemoryVersion"("memoryId", "version");

-- CreateIndex
CREATE INDEX "AgentMemoryUse_taskId_idx" ON "AgentMemoryUse"("taskId");

-- CreateIndex
CREATE INDEX "AgentMemoryUse_memoryId_createdAt_idx" ON "AgentMemoryUse"("memoryId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentMemoryUse_brandId_createdAt_idx" ON "AgentMemoryUse"("brandId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentMemory_brandId_scope_status_enabled_idx" ON "AgentMemory"("brandId", "scope", "status", "enabled");

-- CreateIndex
CREATE INDEX "AgentMemory_brandId_contentHash_idx" ON "AgentMemory"("brandId", "contentHash");

-- CreateIndex
CREATE INDEX "AgentMemory_brandId_agentId_idx" ON "AgentMemory"("brandId", "agentId");

-- CreateIndex
CREATE INDEX "AgentMemory_expiresAt_idx" ON "AgentMemory"("expiresAt");

-- AddForeignKey
ALTER TABLE "AgentMemoryVersion" ADD CONSTRAINT "AgentMemoryVersion_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "AgentMemory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentMemoryUse" ADD CONSTRAINT "AgentMemoryUse_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "AgentMemory"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: memories that existed before this migration keep working as they did
-- (readable business-wide) and get the closest category. Rows with no agent behind
-- them were typed in by a person, so they count as owner-defined and approved.
UPDATE "AgentMemory" SET "category" = CASE "kind"
  WHEN 'finding' THEN 'market_research'
  WHEN 'strategy' THEN 'strategy'
  WHEN 'campaign' THEN 'campaign_history'
  WHEN 'asset' THEN 'content'
  WHEN 'performance' THEN 'performance'
  WHEN 'preference' THEN 'instructions'
  WHEN 'audience' THEN 'audience'
  WHEN 'objective' THEN 'business_info'
  WHEN 'learning' THEN 'decisions'
  WHEN 'lead_source' THEN 'leads'
  WHEN 'consented_contact' THEN 'contacts'
  ELSE 'business_info' END;
UPDATE "AgentMemory" SET "source" = 'user', "approvedAt" = "createdAt" WHERE "sourceAgent" IS NULL;
UPDATE "AgentMemory" SET "approvedAt" = "createdAt" WHERE "approvedAt" IS NULL AND "source" = 'agent';

-- Every existing memory starts with a version 1 so its history is complete from day one.
INSERT INTO "AgentMemoryVersion" ("id", "memoryId", "brandId", "version", "title", "content", "category", "changeType", "changedBy", "changedByType", "createdAt")
SELECT gen_random_uuid()::text, "id", "brandId", 1, "title", "content", "category", 'create', COALESCE("sourceAgent", 'system'),
  CASE WHEN "sourceAgent" IS NULL THEN 'user' ELSE 'agent' END, "createdAt"
FROM "AgentMemory";
