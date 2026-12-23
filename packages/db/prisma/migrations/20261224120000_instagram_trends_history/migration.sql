-- CreateTable
CREATE TABLE "IgTrendAccountSnapshot" (
    "id" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "own" BOOLEAN NOT NULL,
    "takenOn" DATE NOT NULL,
    "followers" INTEGER,
    "mediaCount" INTEGER,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IgTrendAccountSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IgTrendAccountSnapshot_scopeKey_handle_takenOn_key" ON "IgTrendAccountSnapshot"("scopeKey", "handle", "takenOn");

-- Copy the follower readings already collected (the Reel rows are only read, never changed).
INSERT INTO "IgTrendAccountSnapshot" ("id", "scopeKey", "handle", "own", "takenOn", "followers", "takenAt")
SELECT DISTINCT ON ("scopeKey", "handle", "takenOn")
       gen_random_uuid()::text, "scopeKey", "handle", "own", "takenOn", "followers", "takenAt"
FROM "IgTrendSnapshot"
WHERE "followers" IS NOT NULL
ORDER BY "scopeKey", "handle", "takenOn", "takenAt" DESC;
