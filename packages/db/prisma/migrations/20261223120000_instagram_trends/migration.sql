-- CreateTable
CREATE TABLE "IgTrendSnapshot" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "own" BOOLEAN NOT NULL,
    "mediaId" TEXT NOT NULL,
    "takenOn" DATE NOT NULL,
    "postedAt" TIMESTAMP(3),
    "permalink" TEXT,
    "caption" TEXT NOT NULL DEFAULT '',
    "followers" INTEGER,
    "views" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IgTrendSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IgTrendSnapshot_scopeKey_handle_takenOn_idx" ON "IgTrendSnapshot"("scopeKey", "handle", "takenOn");

-- CreateIndex
CREATE UNIQUE INDEX "IgTrendSnapshot_scopeKey_mediaId_takenOn_key" ON "IgTrendSnapshot"("scopeKey", "mediaId", "takenOn");

