/** Prints a fresh VAPID key pair: pnpm --filter @catgpt/api notifications:keys */
import { randomBytes } from "node:crypto";
import { generateVapidKeys } from "./services/notifications/webpush.js";

const keys = generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log("VAPID_SUBJECT=mailto:you@your-domain.com");
console.log(`NOTIFY_ADMIN_TOKEN=${randomBytes(32).toString("hex")}`);
