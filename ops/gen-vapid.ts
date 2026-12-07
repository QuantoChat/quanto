// Prints a fresh VAPID (RFC 8292) P-256 key pair for Quanto's Web Push.
// Usage: npx tsx ops/gen-vapid.ts [mailto:ops@example.org]
// Put the three lines in the relay's environment file (never in Git or the frontend).
import { generateKeyPairSync } from "node:crypto";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = privateKey.export({ format: "jwk" }) as {
  d: string;
  x: string;
  y: string;
};
const publicKey = Buffer.concat([
  Buffer.from([4]),
  Buffer.from(jwk.x, "base64url"),
  Buffer.from(jwk.y, "base64url"),
]).toString("base64url");
const subject = process.argv[2] || "mailto:you@example.org";
if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject))
  throw Error("Subject must be mailto:address or an https:// URL.");
console.log("QUANTO_VAPID_PUBLIC=" + publicKey);
console.log("QUANTO_VAPID_PRIVATE=" + jwk.d);
console.log("QUANTO_VAPID_SUBJECT=" + subject);
if (!process.argv[2])
  console.error(
    "Replace QUANTO_VAPID_SUBJECT with a real contact (mailto: or https:).",
  );
