-- CRM intelligence: temperature and explainable scores, pipelines and deals, next actions and
-- recurring follow-ups, automations. Only adds columns, tables and indexes; existing values stay.
ALTER TABLE "CrmLead" ADD COLUMN "temperature" TEXT,
ADD COLUMN "temperatureManual" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "scoreManual" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "autoScore" INTEGER,
ADD COLUMN "scoreReasons" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN "scoredAt" TIMESTAMP(3),
ADD COLUMN "pipelineId" TEXT,
ADD COLUMN "pipelineStage" TEXT,
ADD COLUMN "stageChangedAt" TIMESTAMP(3),
ADD COLUMN "dealValue" DECIMAL(15,2),
ADD COLUMN "dealProbability" INTEGER,
ADD COLUMN "expectedCloseOn" DATE,
ADD COLUMN "closedAt" TIMESTAMP(3),
ADD COLUMN "lostReason" TEXT,
ADD COLUMN "nextAction" TEXT,
ADD COLUMN "followUpEveryDays" INTEGER,
ADD COLUMN "firstResponseAt" TIMESTAMP(3);

CREATE INDEX "CrmLead_brandId_temperature_idx" ON "CrmLead"("brandId", "temperature");
CREATE INDEX "CrmLead_brandId_pipelineId_pipelineStage_idx" ON "CrmLead"("brandId", "pipelineId", "pipelineStage");
CREATE INDEX "CrmLead_brandId_createdAt_idx" ON "CrmLead"("brandId", "createdAt");
CREATE INDEX "CrmLead_brandId_email_idx" ON "CrmLead"("brandId", "email");

-- Reports need when a lead was closed and first answered. Taken from the recorded history
-- (the last stage change to won/lost; the first call, note or change by a person); a closed
-- lead with no recorded stage change uses its last update.
UPDATE "CrmLead" l SET "closedAt" = COALESCE(
  (SELECT max(a."createdAt") FROM "CrmActivity" a WHERE a."leadId" = l."id" AND a."kind" = 'stage' AND a."text" LIKE '%→ ' || l."stage"),
  l."updatedAt")
WHERE l."stage" IN ('won', 'lost');

UPDATE "CrmLead" l SET "firstResponseAt" = (
  SELECT min(a."createdAt") FROM "CrmActivity" a
  WHERE a."leadId" = l."id" AND a."userId" IS NOT NULL AND a."kind" IN ('note', 'call', 'stage', 'owner', 'followup'));

CREATE TABLE "CrmSettings" (
    "brandId" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmSettings_pkey" PRIMARY KEY ("brandId")
);

ALTER TABLE "CrmSettings" ADD CONSTRAINT "CrmSettings_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CrmPipeline" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "stages" JSONB NOT NULL,
    "rotDays" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmPipeline_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmPipeline_brandId_position_idx" ON "CrmPipeline"("brandId", "position");

ALTER TABLE "CrmPipeline" ADD CONSTRAINT "CrmPipeline_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CrmScoreEvent" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "score" INTEGER,
    "temperature" TEXT,
    "kind" TEXT NOT NULL,
    "reason" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmScoreEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmScoreEvent_leadId_createdAt_idx" ON "CrmScoreEvent"("leadId", "createdAt");

ALTER TABLE "CrmScoreEvent" ADD CONSTRAINT "CrmScoreEvent_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "CrmLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CrmAutomation" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "trigger" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "createdById" TEXT,
    "runCount" INTEGER NOT NULL DEFAULT 0,
    "lastRunAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmAutomation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmAutomation_brandId_trigger_idx" ON "CrmAutomation"("brandId", "trigger");

ALTER TABLE "CrmAutomation" ADD CONSTRAINT "CrmAutomation_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CrmAutomationRun" (
    "id" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "leadId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAutomationRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CrmAutomationRun_automationId_dedupeKey_key" ON "CrmAutomationRun"("automationId", "dedupeKey");
CREATE INDEX "CrmAutomationRun_brandId_createdAt_idx" ON "CrmAutomationRun"("brandId", "createdAt");

ALTER TABLE "CrmAutomationRun" ADD CONSTRAINT "CrmAutomationRun_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "CrmAutomation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
