-- CreateTable
CREATE TABLE "shooting_guides" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "script" TEXT NOT NULL DEFAULT '',
    "aspect" TEXT NOT NULL DEFAULT '9:16',
    "scenes" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "data" JSONB NOT NULL,
    "shareToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shooting_guides_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "shooting_guides_shareToken_key" ON "shooting_guides"("shareToken");

-- CreateIndex
CREATE INDEX "shooting_guides_userId_updatedAt_idx" ON "shooting_guides"("userId", "updatedAt");

-- AddForeignKey
ALTER TABLE "shooting_guides" ADD CONSTRAINT "shooting_guides_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
