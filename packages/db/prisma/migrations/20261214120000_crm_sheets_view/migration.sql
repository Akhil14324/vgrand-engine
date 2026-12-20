-- CRM Sheets View: readable lead ids, more lead fields, archiving, saved views and an audit trail.
-- Only adds columns and tables. SERIAL also numbers the leads that already exist.
ALTER TABLE "CrmLead" ADD COLUMN "number" SERIAL NOT NULL,
ADD COLUMN "email" TEXT,
ADD COLUMN "company" TEXT,
ADD COLUMN "priority" TEXT,
ADD COLUMN "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "lastContactedAt" TIMESTAMP(3),
ADD COLUMN "archivedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "CrmLead_number_key" ON "CrmLead"("number");
CREATE INDEX "CrmLead_brandId_updatedAt_idx" ON "CrmLead"("brandId", "updatedAt");
CREATE INDEX "CrmLead_brandId_archivedAt_idx" ON "CrmLead"("brandId", "archivedAt");

CREATE TABLE "CrmSavedView" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmSavedView_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmSavedView_brandId_idx" ON "CrmSavedView"("brandId");

ALTER TABLE "CrmSavedView" ADD CONSTRAINT "CrmSavedView_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CrmAuditEvent" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAuditEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmAuditEvent_brandId_createdAt_idx" ON "CrmAuditEvent"("brandId", "createdAt");

ALTER TABLE "CrmAuditEvent" ADD CONSTRAINT "CrmAuditEvent_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
