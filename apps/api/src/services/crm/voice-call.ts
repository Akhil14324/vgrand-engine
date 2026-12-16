import { env } from "../../env.js";

/**
 * Rings a team member and plays the recorded message set up in an Exotel call flow
 * (Exotel "Connect number to call flow" API). Off until all the EXOTEL_* vars are set.
 */

export const voiceCallConfigured = () => !!(env.EXOTEL_SID && env.EXOTEL_API_KEY && env.EXOTEL_API_TOKEN && env.EXOTEL_CALLER_ID && env.EXOTEL_FLOW_ID);

/** `phone` is digits with the country code. Throws if Exotel refuses the call. */
export async function placeReminderCall(phone: string): Promise<void> {
  if (!voiceCallConfigured()) throw new Error("Exotel is not configured");
  const sid = encodeURIComponent(env.EXOTEL_SID!);
  const res = await fetch(`${env.EXOTEL_BASE_URL ?? "https://api.exotel.com"}/v1/Accounts/${sid}/Calls/connect.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${env.EXOTEL_API_KEY}:${env.EXOTEL_API_TOKEN}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      From: `+${phone}`,
      CallerId: env.EXOTEL_CALLER_ID!,
      Url: `http://my.exotel.com/${sid}/exoml/start_voice/${env.EXOTEL_FLOW_ID}`,
      CallType: "trans",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Exotel refused the call (${res.status})`);
}
