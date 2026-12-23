/**
 * Safe database diagnostics. Every string returned is written here: nothing is
 * copied from the connection string or from an error message.
 */
const HOSTS = [
  [/\.railway\.internal$/i, "Railway internal"],
  [/\.(rlwy\.net|railway\.app)$/i, "Railway public"],
  [/\.supabase\.(co|com)$/i, "Supabase"],
  [/^(localhost|127\.0\.0\.1|\[::1\])$/i, "this computer"],
];

/** `problem` is set only when the value cannot work from this computer. */
export function describeUrl(value, { insideRailway = false } = {}) {
  const v = String(value ?? "");
  const bad = (problem) => ({ problem, host: "unknown", ssl: false });
  if (/\p{Cc}/u.test(v)) return bad("The value holds a control character, so the paste did not work. Paste with a right-click.");
  if (v.length < 12) return bad("The value is too short to be a connection string, so the paste probably failed.");
  if (/^["']|["']$/.test(v)) return bad("Remove the quotes around the value.");
  if (/^[A-Z_]+=/.test(v)) return bad("Paste only the value, without the NAME= part.");
  if (v.includes("${{")) return bad("This is a Railway reference, not its value. Reveal and copy the resolved value.");
  if (!/^postgres(ql)?:\/\//i.test(v)) return bad("The value must start with postgresql:// or postgres://");
  let url;
  try {
    url = new URL(v);
  } catch {
    return bad("The address cannot be read. A password with # / or ? must be percent-encoded, or the copy is incomplete.");
  }
  const host = HOSTS.find(([re]) => re.test(url.hostname))?.[1] ?? "other";
  const ssl = url.searchParams.has("sslmode");
  if (host === "Railway internal" && !insideRailway) return { problem: "This is Railway's internal address. It only works inside Railway: use the public one.", host, ssl };
  return { problem: null, host, ssl };
}

const BY_CODE = {
  P1000: "The server was reached but refused the username or password. Copy the whole string again.",
  P1001: "The server could not be reached. Check that it is the public address and port, and that your network allows it.",
  P1002: "The server was reached but timed out. Try again.",
  P1003: "The database named at the end of the address does not exist.",
  P1008: "The database took too long to answer. Try again.",
  P1010: "This user is not allowed to access the database.",
  P1011: "The encrypted (TLS) connection failed. Check the sslmode part of the address.",
  P1012: "The connection string is not in a valid form.",
  P1013: "The connection string is not in a valid form. A special character in the password may need percent-encoding.",
  P1017: "The server closed the connection.",
  P2021: "Connected, but an expected table is missing: this may be the wrong database.",
  P2022: "Connected, but an expected column is missing: this may be the wrong database.",
  P2024: "Timed out waiting for a database connection.",
  P2028: "The read took too long and was cancelled. Try again.",
};

/** Returns "Database (CODE): fixed explanation", or null if this is not a database error. */
export function describeError(e) {
  if (!String(e?.name ?? "").startsWith("PrismaClient")) return null;
  const raw = e.errorCode ?? e.code;
  let code = /^P\d{4}$/.test(raw ?? "") ? raw : null;
  if (!code) {
    // Used only to choose a code; the message itself is never shown.
    const m = String(e.message ?? "");
    if (/query engine/i.test(m)) return "Database (engine): the Prisma engine for this computer could not be loaded.";
    if (/TLS|SSL/.test(m)) code = "P1011";
    else if (/authentication failed/i.test(m)) code = "P1000";
    else if (/reach database/i.test(m)) code = "P1001";
  }
  return `Database (${code ?? e.name}): ${BY_CODE[code] ?? "the connection failed. No further safe detail is available."}`;
}

/** Connects and reads nothing but the number 1, inside a read-only transaction. */
export async function checkDatabase(prisma) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    await tx.$queryRawUnsafe("SELECT 1");
  });
}
