-- CreateTable
CREATE TABLE "IgProduction" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ideaId" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "brief" JSONB NOT NULL,
    "evidence" JSONB NOT NULL,
    "projectId" TEXT,
    "startedById" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IgProduction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IgProduction_ideaId_format_key" ON "IgProduction"("ideaId", "format");

-- CreateIndex
CREATE INDEX "IgProduction_scopeKey_brandId_idx" ON "IgProduction"("scopeKey", "brandId");
