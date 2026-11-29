-- CreateTable
CREATE TABLE "MarketingThread" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketingThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketingMessage" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "text" TEXT NOT NULL DEFAULT '',
    "thoughts" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'done',
    "error" TEXT,
    "sources" JSONB NOT NULL DEFAULT '[]',
    "card" JSONB,
    "guardNotes" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketingMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketingRule" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketingRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketingLearning" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "confidence" TEXT NOT NULL DEFAULT 'low',
    "status" TEXT NOT NULL DEFAULT 'observation',
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketingLearning_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketingDecision" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketingDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MarketingThread_brandId_updatedAt_idx" ON "MarketingThread"("brandId", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "MarketingMessage_threadId_createdAt_idx" ON "MarketingMessage"("threadId", "createdAt");

-- CreateIndex
CREATE INDEX "MarketingRule_brandId_idx" ON "MarketingRule"("brandId");

-- CreateIndex
CREATE INDEX "MarketingLearning_brandId_agent_idx" ON "MarketingLearning"("brandId", "agent");

-- CreateIndex
CREATE INDEX "MarketingDecision_brandId_createdAt_idx" ON "MarketingDecision"("brandId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "MarketingThread" ADD CONSTRAINT "MarketingThread_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingMessage" ADD CONSTRAINT "MarketingMessage_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "MarketingThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingRule" ADD CONSTRAINT "MarketingRule_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingLearning" ADD CONSTRAINT "MarketingLearning_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketingDecision" ADD CONSTRAINT "MarketingDecision_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

