import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIdentity, request } from "../src/crypto.ts";

// The iPhone app (capacitor://localhost) calls the relay cross-origin; only listed app origins
// get CORS answers, and website behaviour is unchanged.
const dir = mkdtempSync(join(tmpdir(), "quanto-cors-")),
  dbPath = join(dir, "relay.sqlite");
const APP = "capacitor://localhost",
  WEB = "https://web.example";
let origin = "";
let proc: ReturnType<typeof spawn>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
test.before(async () => {
  proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: {
      ...process.env,
      PORT: "0",
      QUANTO_DB: dbPath,
      QUANTO_ORIGINS: WEB,
      QUANTO_APP_ORIGINS: APP,
      QUANTO_NEW_IDS_PER_IP_HOUR: "100000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout!.on("data", (x) => {
    const m = x.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
    if (m) origin = m[0];
  });
  for (let n = 0; n < 100 && !origin; n++) await sleep(100);
  for (let n = 0; n < 50; n++) {
    try {
      if ((await fetch(origin + "/api/ready")).ok) break;
    } catch {}
    await sleep(100);
  }
});
test.after(() => {
  proc.kill();
  rmSync(dir, { recursive: true, force: true });
});
const preflight = (from: string, path = "/api/sync") =>
  fetch(origin + path, {
    method: "OPTIONS",
    headers: {
      Origin: from,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });
const signed = (from: string) => {
  const i = createIdentity("App user");
  return fetch(origin + "/api/register", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: from },
    body: JSON.stringify(request(i, "register", { card: i.card })),
  });
};

test("the app origin gets a CORS preflight answer", async () => {
  const r = await preflight(APP);
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("access-control-allow-origin"), APP);
  assert.match(r.headers.get("access-control-allow-methods") || "", /POST/);
  assert.match(r.headers.get("access-control-allow-headers") || "", /Content-Type/i);
});

test("signed app requests work and carry CORS headers", async () => {
  const r = await signed(APP);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), APP);
  assert.match(r.headers.get("access-control-expose-headers") || "", /Retry-After/);
});

test("unsigned app requests are still rejected by signature checks", async () => {
  const r = await fetch(origin + "/api/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: APP },
    body: JSON.stringify({ after: 0 }),
  });
  assert.ok(r.status >= 400 && r.status < 500);
});

test("unlisted origins get no CORS and are refused", async () => {
  for (const bad of ["capacitor://evil", "https://evil.example", "null"]) {
    const p = await preflight(bad);
    assert.equal(p.status, 403);
    assert.equal(p.headers.get("access-control-allow-origin"), null);
    const r = await signed(bad);
    assert.equal(r.status, 403);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
  }
});

test("website origin behaves as before (no CORS headers)", async () => {
  const r = await signed(WEB);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), null);
});

test("app origin is not allowed outside the API", async () => {
  const r = await fetch(origin + "/", { headers: { Origin: APP } });
  assert.equal(r.status, 403);
});
