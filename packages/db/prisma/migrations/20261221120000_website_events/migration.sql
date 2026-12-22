-- CreateTable
CREATE TABLE "website_events" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "label" TEXT,
    "page" TEXT,
    "sessionId" TEXT,
    "device" TEXT,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "referrer" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "website_events_brandId_createdAt_idx" ON "website_events"("brandId", "createdAt");

-- AddForeignKey
ALTER TABLE "website_events" ADD CONSTRAINT "website_events_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
