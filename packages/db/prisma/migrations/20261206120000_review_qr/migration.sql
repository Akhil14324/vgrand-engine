-- CreateTable
CREATE TABLE "ReviewLocation" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "googleReviewUrl" TEXT NOT NULL,
    "minPublicStars" INTEGER NOT NULL DEFAULT 4,
    "promptStyle" TEXT NOT NULL DEFAULT '',
    "keywords" JSONB NOT NULL DEFAULT '[]',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "scanCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewLocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewSubmission" (
    "id" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "suggestions" JSONB NOT NULL DEFAULT '[]',
    "copiedText" TEXT,
    "copiedAt" TIMESTAMP(3),
    "redirectedAt" TIMESTAMP(3),
    "feedback" TEXT,
    "contactName" TEXT,
    "contactPhone" TEXT,
    "status" TEXT NOT NULL DEFAULT 'new',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReviewLocation_slug_key" ON "ReviewLocation"("slug");

-- CreateIndex
CREATE INDEX "ReviewLocation_brandId_createdAt_idx" ON "ReviewLocation"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "ReviewSubmission_locationId_createdAt_idx" ON "ReviewSubmission"("locationId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ReviewSubmission_locationId_outcome_status_idx" ON "ReviewSubmission"("locationId", "outcome", "status");

-- AddForeignKey
ALTER TABLE "ReviewLocation" ADD CONSTRAINT "ReviewLocation_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewSubmission" ADD CONSTRAINT "ReviewSubmission_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "ReviewLocation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
