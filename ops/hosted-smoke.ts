import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  createIdentity,
  request,
  encryptMessage,
  decryptMessage,
} from "../src/crypto.ts";
const origin = process.env.SMOKE_ORIGIN;
if (!origin || !/^https:\/\/(quanto-[a-z0-9-]+\.vercel\.app|(www\.)?quantochat\.xyz)$/.test(origin))
  throw Error("Set SMOKE_ORIGIN to the verified Quanto Vercel URL");
const dir = mkdtempSync(join(tmpdir(), "quanto-smoke-"));
async function post(
  action: string,
  identity: ReturnType<typeof createIdentity>,
  data: unknown,
) {
  if (process.env.SMOKE_PUBLIC === "1") {
    const res = await fetch(origin + "/api/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin! },
      body: JSON.stringify(request(identity, action, data)),
      signal: AbortSignal.timeout(20000),
    });
    const body = await res.json();
    if (!res.ok) throw Error("Hosted " + action + " rejected: " + body.error);
    return body;
  }
  const path = join(dir, "request.json");
  writeFileSync(path, JSON.stringify(request(identity, action, data)), {
    mode: 0o600,
  });
  const result = spawnSync(
    "node",
    [
      "node_modules/vercel/dist/vc.js",
      "curl",
      "/api/" + action,
      "--deployment",
      origin!,
      "--scope",
      "121-1d31",
      "--",
      "--silent",
      "--show-error",
      "--fail-with-body",
      "-X",
      "POST",
      "-H",
      "Content-Type: application/json",
      "-H",
      "Origin: " + origin,
      "--data-binary",
      "@" + path,
    ],
    { encoding: "utf8", timeout: 45000 },
  );
  if (result.status !== 0)
    throw Error("Hosted " + action + " failed: " + result.stdout.slice(0, 300));
  return JSON.parse(result.stdout);
}
try {
  const a = createIdentity("Quanto release test A"),
    b = createIdentity("Quanto release test B");
  await post("register", a, { card: a.card });
  await post("register", b, { card: b.card });
  assert.deepEqual((await post("contact", a, {id: b.card.id})).card, b.card);
  await post("allow", a, { senders: [b.card.id] });
  await post("allow", b, { senders: [a.card.id] });
  const text = "Quanto hosted encryption check " + crypto.randomUUID();
  const envelope = await encryptMessage(a, b.card, { text });
  await post("send", a, { envelope });
  const received = await post("sync", b, { after: 0 });
  assert.equal(received.messages.length, 1);
  assert.equal(
    (await decryptMessage(b, a.card, received.messages[0].envelope)).text,
    text,
  );
  const reply = await encryptMessage(b, a.card, { text: "Verified reply" });
  await post("send", b, { envelope: reply });
  const back = await post("sync", a, { after: 0 });
  assert.equal(back.messages.length, 2);
  assert.equal(
    (await decryptMessage(a, b.card, back.messages[1].envelope)).text,
    "Verified reply",
  );
  console.log(
    "PASS: hosted registration, contact-link lookup, mutual contact permissions, encrypted delivery and reply through Vercel → HTTPS relay → durable SQLite.",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
