-- MCP connector: registered apps, one-time codes, connections and the trail of changes. Adds four tables only.
CREATE TABLE "McpClient" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "redirectUris" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpClient_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "McpCode" (
    "codeHash" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "McpCode_pkey" PRIMARY KEY ("codeHash")
);

CREATE TABLE "McpGrant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "accessHash" TEXT NOT NULL,
    "accessExpiresAt" TIMESTAMP(3) NOT NULL,
    "refreshHash" TEXT NOT NULL,
    "previousRefreshHash" TEXT,
    "refreshExpiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpGrant_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "McpAudit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "request" JSONB,
    "status" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpAudit_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "McpGrant_accessHash_key" ON "McpGrant"("accessHash");
CREATE UNIQUE INDEX "McpGrant_refreshHash_key" ON "McpGrant"("refreshHash");
CREATE INDEX "McpGrant_userId_idx" ON "McpGrant"("userId");
CREATE INDEX "McpGrant_previousRefreshHash_idx" ON "McpGrant"("previousRefreshHash");
CREATE INDEX "McpAudit_userId_createdAt_idx" ON "McpAudit"("userId", "createdAt");

ALTER TABLE "McpCode" ADD CONSTRAINT "McpCode_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "McpClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "McpGrant" ADD CONSTRAINT "McpGrant_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "McpClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Supabase serves the public schema over its own API: with row security on and no policy, only this server
-- (which connects as the owner) can read or write these tables.
ALTER TABLE "McpClient" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "McpCode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "McpGrant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "McpAudit" ENABLE ROW LEVEL SECURITY;
