-- AlterTable
ALTER TABLE "WhatsappNumber" ADD COLUMN     "ownerPhone" TEXT,
ADD COLUMN     "priceLakh" DOUBLE PRECISION,
ADD COLUMN     "reminderTemplate" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "siteAddress" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "siteMapUrl" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "visitDays" INTEGER[] DEFAULT ARRAY[6, 0]::INTEGER[],
ADD COLUMN     "visitEnd" TEXT NOT NULL DEFAULT '17:00',
ADD COLUMN     "visitStart" TEXT NOT NULL DEFAULT '10:00',
ADD COLUMN     "visitStepMin" INTEGER NOT NULL DEFAULT 60;

-- AlterTable
ALTER TABLE "WhatsappContact" ADD COLUMN     "hotAlertedAt" TIMESTAMP(3),
ADD COLUMN     "score" INTEGER,
ADD COLUMN     "sourceCode" TEXT,
ADD COLUMN     "sourceLabel" TEXT;

-- AlterTable
ALTER TABLE "CrmLead" ADD COLUMN     "score" INTEGER,
ADD COLUMN     "sourceCode" TEXT;

-- CreateTable
CREATE TABLE "TrackingLink" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "messageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrackingLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SiteVisit" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "numberId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "name" TEXT,
    "phone" TEXT NOT NULL,
    "slotAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'booked',
    "brokerPhone" TEXT,
    "sourceCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteVisit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TrackingLink_brandId_code_key" ON "TrackingLink"("brandId", "code");

-- CreateIndex
CREATE INDEX "SiteVisit_brandId_slotAt_idx" ON "SiteVisit"("brandId", "slotAt");

-- CreateIndex
CREATE INDEX "SiteVisit_contactId_idx" ON "SiteVisit"("contactId");

-- AddForeignKey
ALTER TABLE "TrackingLink" ADD CONSTRAINT "TrackingLink_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SiteVisit" ADD CONSTRAINT "SiteVisit_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

