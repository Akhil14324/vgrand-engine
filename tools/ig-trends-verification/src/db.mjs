/**
 * Reads one connected Instagram account and its saved rivals inside a
 * READ ONLY transaction, so Postgres itself rejects any write. Never calls the
 * app's token refresh code, which can update the row.
 */
import { createDecipheriv } from "node:crypto";

/** Same format as apps/api/src/lib/social-crypto.ts: base64("iv.tag.ciphertext"). Decrypt only. */
export function decryptToken(encoded, keyHex) {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex ?? "")) throw new Error("SOCIAL_TOKEN_KEY must be 64 hex characters");
  const parts = Buffer.from(encoded, "base64").toString("utf8").split(".");
  if (parts.length !== 3) throw new Error("Stored token is malformed");
  const [iv, tag, data] = parts.map((p) => Buffer.from(p, "base64"));
  try {
    const d = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv, { authTagLength: 16 });
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString("utf8");
  } catch {
    throw new Error("Stored token could not be decrypted (wrong SOCIAL_TOKEN_KEY?)");
  }
}

const norm = (h) => String(h ?? "").replace(/^@/, "").toLowerCase();

/**
 * Reads only rows that match the handle. The encrypted token is read for one row,
 * after it has been chosen. Other users' setups and rivals are never used.
 */
export async function loadAccount(prisma, { handle, keyHex }) {
  const wanted = norm(handle);
  if (!/^[a-z0-9._]{1,30}$/.test(wanted)) throw new Error("No saved Instagram account matches. Check --account.");
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const found = await tx.socialAccount.findMany({
      where: { platform: "instagram", handle: { in: [wanted, `@${wanted}`], mode: "insensitive" } },
      select: { id: true, userId: true, handle: true, status: true, externalAccountId: true },
    });
    // The database's case-insensitive match treats "_" as a wildcard: check exactly.
    const rows = found.filter((a) => norm(a.handle) === wanted);
    const setups = rows.length
      ? await tx.instagramSetup.findMany({ where: { accountId: { in: rows.map((a) => a.id) } }, select: { accountId: true, competitors: true } })
      : [];
    const saved = rows.filter((a) => setups.some((s) => s.accountId === a.id));
    if (!saved.length) throw new Error("No saved Instagram account matches. Set it on the Instagram page, or check --account.");
    if (new Set(saved.map((a) => a.userId)).size > 1) throw new Error("Several users have saved this account, so it cannot be told which is yours. Nothing was sent.");
    if (new Set(saved.map((a) => a.externalAccountId)).size > 1) throw new Error("Several Instagram accounts are saved under this handle. Nothing was sent.");
    const account = saved.find((a) => a.status === "active");
    if (!account) throw new Error("That account needs to be reconnected in the app first.");
    const rivals = [...new Set(setups.flatMap((s) => s.competitors))].slice(0, 3);
    const secret = await tx.socialAccount.findUnique({ where: { id: account.id }, select: { accessTokenEnc: true } });
    return { token: decryptToken(secret.accessTokenEnc, keyHex), igUserId: account.externalAccountId, ownHandle: wanted, rivals };
  });
}
