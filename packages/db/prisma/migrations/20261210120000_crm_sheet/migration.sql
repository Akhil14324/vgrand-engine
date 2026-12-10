-- CRM table: the team's own columns and their values.
ALTER TABLE "CrmLead" ADD COLUMN "custom" JSONB NOT NULL DEFAULT '{}';

CREATE TABLE "CrmSheet" (
    "brandId" TEXT NOT NULL,
    "columns" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmSheet_pkey" PRIMARY KEY ("brandId")
);

ALTER TABLE "CrmSheet" ADD CONSTRAINT "CrmSheet_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
