-- AlterTable
ALTER TABLE "WhatsappNumber" ADD COLUMN     "loanBank" TEXT NOT NULL DEFAULT 'SBI',
ADD COLUMN     "loanThreshold" INTEGER NOT NULL DEFAULT 35,
ADD COLUMN     "missedCallTemplate" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "missedCallToken" TEXT,
ADD COLUMN     "nriFaq" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "WhatsappContact" ADD COLUMN     "loanAnswers" JSONB,
ADD COLUMN     "loanResult" TEXT,
ADD COLUMN     "nri" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "SiteVisit" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'site';

-- CreateTable
CREATE TABLE "ObjectionReport" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "topics" JSONB NOT NULL,
    "messages" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ObjectionReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ObjectionReport_brandId_createdAt_idx" ON "ObjectionReport"("brandId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsappNumber_missedCallToken_key" ON "WhatsappNumber"("missedCallToken");

-- AddForeignKey
ALTER TABLE "ObjectionReport" ADD CONSTRAINT "ObjectionReport_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

