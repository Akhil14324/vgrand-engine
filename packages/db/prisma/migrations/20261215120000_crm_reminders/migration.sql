-- AlterTable
ALTER TABLE "CrmLead" ADD COLUMN     "callNowFor" TEXT,
ADD COLUMN     "followUpTime" TEXT,
ADD COLUMN     "headsUpFor" TEXT,
ADD COLUMN     "sourceMediaId" TEXT;

-- AlterTable
ALTER TABLE "CrmInstagramRoute" ADD COLUMN     "captureAll" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "CrmAlertSetting" (
    "brandId" TEXT NOT NULL,
    "userIds" TEXT[],
    "whatsapp" BOOLEAN NOT NULL DEFAULT false,
    "phones" JSONB NOT NULL DEFAULT '{}',
    "voice" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmAlertSetting_pkey" PRIMARY KEY ("brandId")
);

-- AddForeignKey
ALTER TABLE "CrmAlertSetting" ADD CONSTRAINT "CrmAlertSetting_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
