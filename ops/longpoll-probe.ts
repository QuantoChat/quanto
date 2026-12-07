// Checks that a parked sync request survives the hosting proxy for its full wait.
import { createIdentity, request } from "../src/crypto.ts";
const origin = process.env.SMOKE_ORIGIN;
if (!origin) throw Error("Set SMOKE_ORIGIN");
const a = await createIdentity("Longpoll probe");
async function post(action: string, data: unknown, ms = 45000) {
  const t = Date.now();
  const res = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(request(a, action, data)),
    signal: AbortSignal.timeout(ms),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, ms: Date.now() - t, body };
}
console.log("register", (await post("register", { card: a.card })).status);
const r = await post("sync", { after: 0, wait: 25000 });
console.log("parked sync:", r.status, r.ms + " ms", Array.isArray(r.body.rooms) ? "rooms ok" : "no rooms field (old relay)");
