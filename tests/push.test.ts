import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { generateKeyPairSync, createPublicKey, verify } from "node:crypto";
import {
  createPush,
  loadVapid,
  pushSchema,
  validEndpoint,
  vapidToken,
  PUSH_LIMITS,
} from "../server/push.ts";
import {
  createIdentity,
  encryptMessage,
  request,
  sign,
  type Identity,
} from "../src/crypto.ts";
import {
  createGroup,
  memberStateBody,
  batchBody,
  groupCommit,
} from "../src/social.ts";

function vapidEnv(subject = "mailto:ops@quanto.test") {
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = privateKey.export({ format: "jwk" }) as {
    d: string;
    x: string;
    y: string;
  };
  return {
    QUANTO_VAPID_PUBLIC: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x, "base64url"),
      Buffer.from(jwk.y, "base64url"),
    ]).toString("base64url"),
    QUANTO_VAPID_PRIVATE: jwk.d,
    QUANTO_VAPID_SUBJECT: subject,
  };
}
const hex = (c: string) => c.repeat(64);
const fcm = (tag: string) => "https://fcm.googleapis.com/fcm/send/" + tag;
const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
function fakeRes() {
  const r = {
    statusCode: 200,
    body: undefined as any,
    status(n: number) {
      r.statusCode = n;
      return r;
    },
    json(b: unknown) {
      r.body = b;
      return r;
    },
  };
  return r;
}
type Call = { url: string; init: RequestInit };
function harness(
  opts: { vapid?: boolean; windowMs?: number; now?: () => number } = {},
) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY, card TEXT)");
  pushSchema(db);
  const env = vapidEnv();
  const calls: Call[] = [];
  const fetchMock = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    const u = String(url);
    calls.push({ url: u, init: init || {} });
    return new Response(null, {
      status: u.includes("/gone/")
        ? 410
        : u.includes("/missing/")
          ? 404
          : u.includes("/flaky/")
            ? 500
            : 201,
    });
  }) as typeof fetch;
  const push = createPush(db, {
    vapid: opts.vapid === false ? null : loadVapid(env),
    fetch: fetchMock,
    windowMs: opts.windowMs ?? 80,
    now: opts.now,
  });
  const act = (id: string, action: string, data: unknown) => {
    const res = fakeRes();
    push.action(
      { v: 1, id, action, nonce: "", time: 0, data, signature: "" },
      res as any,
    );
    return res;
  };
  const subs = (owner?: string) =>
    (owner
      ? db
          .prepare(
            "SELECT endpoint FROM push_subs WHERE owner=? ORDER BY endpoint",
          )
          .all(owner)
      : db.prepare("SELECT endpoint FROM push_subs ORDER BY endpoint").all()
    ).map((r: any) => r.endpoint as string);
  return { db, env, calls, push, act, subs };
}

test("push unit: endpoint validation, VAPID, auth header and payload-less delivery", async (t) => {
  await t.test(
    "only https browser push-service endpoints up to 1000 chars",
    () => {
      for (const ok of [
        fcm("abc:APA91b"),
        "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
        "https://web.push.apple.com/QGx9",
        "https://wns2-bl2p.notify.windows.com/w/?token=BQYAAA%2b",
      ])
        assert.equal(validEndpoint(ok), true, ok);
      for (const bad of [
        "http://fcm.googleapis.com/fcm/send/x",
        "https://127.0.0.1/push",
        "https://localhost/x",
        "https://evilgoogleapis.com/x",
        "https://fcm.googleapis.com.evil.test/x",
        "https://fcm.googleapis.com:8443/x",
        "https://user:pw@fcm.googleapis.com/x",
        "ftp://fcm.googleapis.com/x",
        "not a url",
        "",
        fcm("x".repeat(1000)),
        42,
        null,
      ])
        assert.equal(validEndpoint(bad), false, String(bad).slice(0, 60));
      assert.equal(fcm("x".repeat(1000 - fcm("").length)).length, 1000);
      assert.equal(validEndpoint(fcm("x".repeat(1000 - fcm("").length))), true);
    },
  );
  await t.test(
    "VAPID config: missing disables quietly, broken disables loudly",
    () => {
      const logs: string[] = [];
      const log = (m: string) => logs.push(m);
      assert.equal(loadVapid({}, log), null);
      assert.equal(logs.length, 0);
      const env = vapidEnv(),
        other = vapidEnv();
      assert.ok(loadVapid(env, log));
      assert.equal(
        loadVapid({ ...env, QUANTO_VAPID_SUBJECT: undefined }, log),
        null,
      );
      assert.equal(
        loadVapid({ ...env, QUANTO_VAPID_SUBJECT: "ops@quanto.test" }, log),
        null,
      );
      assert.equal(
        loadVapid(
          { ...env, QUANTO_VAPID_PUBLIC: other.QUANTO_VAPID_PUBLIC },
          log,
        ),
        null,
        "mismatched key pair is rejected",
      );
      assert.equal(
        loadVapid({ ...env, QUANTO_VAPID_PRIVATE: "short" }, log),
        null,
      );
      assert.equal(logs.length, 4);
      assert.ok(
        logs.every((m) => !m.includes(env.QUANTO_VAPID_PRIVATE)),
        "never logs the key",
      );
    },
  );
  await t.test("ES256 JWT verifies against the advertised public key", () => {
    const env = vapidEnv(),
      v = loadVapid(env)!;
    const token = vapidToken(
      v,
      "https://fcm.googleapis.com",
      1_700_000_000_000,
    );
    const [h, b, s] = token.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), {
      typ: "JWT",
      alg: "ES256",
    });
    const claims = JSON.parse(Buffer.from(b, "base64url").toString());
    assert.equal(claims.aud, "https://fcm.googleapis.com");
    assert.equal(claims.sub, "mailto:ops@quanto.test");
    assert.equal(claims.exp, 1_700_000_000 + 12 * 3600);
    const raw = Buffer.from(env.QUANTO_VAPID_PUBLIC, "base64url");
    const pub = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: raw.subarray(1, 33).toString("base64url"),
        y: raw.subarray(33).toString("base64url"),
      },
      format: "jwk",
    });
    assert.equal(Buffer.from(s, "base64url").length, 64);
    assert.ok(
      verify(
        "sha256",
        Buffer.from(h + "." + b),
        { key: pub, dsaEncoding: "ieee-p1363" },
        Buffer.from(s, "base64url"),
      ),
    );
  });
  await t.test(
    "subscribe validation, per-account cap and endpoint ownership",
    () => {
      let clock = 1000;
      const { act, subs } = harness({ now: () => clock });
      const a = hex("a"),
        b = hex("b");
      assert.equal(
        act(a, "push-subscribe", { endpoint: "http://fcm.googleapis.com/x" })
          .statusCode,
        400,
      );
      assert.equal(
        act(a, "push-subscribe", { endpoint: "https://10.0.0.1/x" }).statusCode,
        400,
      );
      assert.equal(
        act(a, "push-subscribe", { endpoint: fcm("y".repeat(1001)) })
          .statusCode,
        400,
      );
      assert.equal(act(a, "push-subscribe", {}).statusCode, 400);
      assert.equal(act(a, "push-subscribe", null).statusCode, 400);
      for (let n = 1; n <= PUSH_LIMITS.subscriptions + 1; n++) {
        clock += 10;
        assert.equal(
          act(a, "push-subscribe", { endpoint: fcm("dev" + n) }).statusCode,
          200,
        );
      }
      assert.equal(
        subs(a).length,
        PUSH_LIMITS.subscriptions,
        "capped at 5 devices",
      );
      assert.ok(
        !subs(a).includes(fcm("dev1")),
        "least recently seen device dropped",
      );
      clock += 10;
      assert.equal(
        act(a, "push-subscribe", { endpoint: fcm("dev2") }).statusCode,
        200,
        "re-subscribe is idempotent",
      );
      assert.equal(subs(a).length, 5);
      // Account switch in the same browser moves the endpoint to the new account.
      assert.equal(
        act(b, "push-subscribe", { endpoint: fcm("dev2") }).statusCode,
        200,
      );
      assert.deepEqual(subs(b), [fcm("dev2")]);
      assert.ok(!subs(a).includes(fcm("dev2")));
      // Unsubscribe only removes the caller's own endpoint.
      assert.equal(
        act(a, "push-unsubscribe", { endpoint: fcm("dev2") }).statusCode,
        200,
      );
      assert.deepEqual(subs(b), [fcm("dev2")]);
      assert.equal(
        act(b, "push-unsubscribe", { endpoint: fcm("dev2") }).statusCode,
        200,
      );
      assert.deepEqual(subs(b), []);
      assert.equal(act(b, "push-unsubscribe", { endpoint: 5 }).statusCode, 400);
    },
  );
  await t.test(
    "payload-less send carries only VAPID auth, TTL and urgency",
    async () => {
      const { act, push, calls, env } = harness();
      const bob = hex("b"),
        alice = hex("a");
      act(bob, "push-subscribe", { endpoint: fcm("bob-phone") });
      act(bob, "push-subscribe", {
        endpoint: "https://web.push.apple.com/bob-ipad",
      });
      push.notify([bob], alice, "message");
      assert.equal(calls.length, 0, "notify returns before any network work");
      await settle();
      assert.equal(calls.length, 2);
      for (const c of calls) {
        assert.equal(c.init.method, "POST");
        assert.equal(c.init.body, undefined, "no payload");
        const h = c.init.headers as Record<string, string>;
        assert.deepEqual(Object.keys(h).sort(), [
          "Authorization",
          "TTL",
          "Topic",
          "Urgency",
        ]);
        assert.equal(h.TTL, "43200");
        assert.equal(h.Urgency, "high");
        assert.equal(h.Topic, "message");
        const m = h.Authorization.match(
          /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/,
        );
        assert.ok(m);
        assert.equal(m![2], env.QUANTO_VAPID_PUBLIC);
        const aud = JSON.parse(
          Buffer.from(m![1].split(".")[1], "base64url").toString(),
        ).aud;
        assert.equal(aud, new URL(c.url).origin);
        assert.ok(
          !JSON.stringify(c).includes(alice),
          "sender id never leaves the relay",
        );
      }
    },
  );
  await t.test(
    "coalesces messages per recipient: one leading and one trailing push",
    async () => {
      const { act, push, calls } = harness({ windowMs: 120 });
      const bob = hex("b");
      act(bob, "push-subscribe", { endpoint: fcm("bob") });
      push.notify([bob], hex("a"), "message");
      await settle();
      assert.equal(calls.length, 1);
      push.notify([bob], hex("a"), "message");
      push.notify([bob], hex("c"), "message");
      push.notify([bob], hex("d"), "message");
      await settle();
      assert.equal(calls.length, 1, "burst inside the window is held");
      await settle(160);
      assert.equal(calls.length, 2, "one trailing push when the window closes");
      await settle(160);
      assert.equal(calls.length, 2, "nothing more without new messages");
      push.notify([bob], hex("a"), "message");
      await settle();
      assert.equal(
        calls.length,
        3,
        "a quiet window allows an immediate push again",
      );
      // Calls are never held back by the message window.
      push.notify([bob], hex("a"), "call");
      await settle();
      assert.equal(calls.length, 4);
      assert.equal((calls[3].init.headers as any).Topic, "call");
      assert.equal((calls[3].init.headers as any).TTL, "45");
      push.notify([bob], hex("a"), "call");
      await settle();
      assert.equal(
        calls.length,
        4,
        "repeated ring from the same caller is damped",
      );
      push.notify([bob], hex("e"), "call");
      await settle();
      assert.equal(calls.length, 5, "a different caller rings");
      push.stop();
    },
  );
  await t.test(
    "per-chat mute, global pause and the service-worker peek",
    async () => {
      const { act, push, calls } = harness({ windowMs: 1 });
      const bob = hex("b"),
        alice = hex("a"),
        room = "0f0f0f0f-1111-4222-8333-444444444444";
      act(bob, "push-subscribe", { endpoint: fcm("bob") });
      assert.equal(
        act(bob, "push-mute", { chat: alice, muted: true }).statusCode,
        200,
      );
      assert.equal(
        act(bob, "push-mute", { chat: room, muted: true }).statusCode,
        200,
      );
      assert.equal(
        act(bob, "push-mute", { chat: "nope", muted: true }).statusCode,
        400,
      );
      assert.equal(
        act(bob, "push-mute", { chat: alice, muted: "yes" }).statusCode,
        400,
      );
      assert.equal(
        act(bob, "push-mute", { chat: bob, muted: true }).statusCode,
        400,
      );
      const cfg = act(bob, "push-config", {}).body;
      assert.equal(cfg.enabled, true);
      assert.deepEqual(cfg.muted, [alice, room].sort());
      assert.equal(cfg.paused, false);
      assert.equal(cfg.devices, 1);
      push.notify([bob], alice, "message");
      push.notify([bob], room, "message");
      await settle();
      assert.equal(calls.length, 0, "muted chats do not push");
      push.notify([bob], hex("c"), "message");
      await settle();
      assert.equal(calls.length, 1, "other chats still push");
      assert.deepEqual(push.peek(fcm("bob")), { kind: "message" });
      push.notify([bob], alice, "call");
      await settle();
      assert.equal(calls.length, 2, "a muted contact's call still rings");
      assert.deepEqual(push.peek(fcm("bob")), { kind: "call" });
      assert.deepEqual(
        push.peek(fcm("bob")),
        { kind: "message" },
        "peek is consumed once",
      );
      assert.deepEqual(push.peek(fcm("someone-else")), { kind: "message" });
      assert.deepEqual(push.peek(undefined), { kind: "message" });
      assert.equal(
        act(bob, "push-mute", { chat: alice, muted: false }).statusCode,
        200,
      );
      await settle(5);
      push.notify([bob], alice, "message");
      await settle();
      assert.equal(calls.length, 3, "unmuted chat pushes again");
      assert.equal(
        act(bob, "push-mute", { chat: "*", muted: true }).statusCode,
        200,
      );
      assert.equal(act(bob, "push-config", {}).body.paused, true);
      await settle(5);
      push.notify([bob], hex("c"), "message");
      push.notify([bob], hex("d"), "call");
      await settle();
      assert.equal(calls.length, 3, "global pause silences messages and calls");
    },
  );
  await t.test(
    "410 and 404 delete the subscription; other failures keep it",
    async () => {
      const { act, push, calls, subs } = harness({ windowMs: 1 });
      const bob = hex("b");
      for (const e of [
        fcm("gone/1"),
        fcm("missing/2"),
        fcm("flaky/3"),
        fcm("ok/4"),
      ])
        act(bob, "push-subscribe", { endpoint: e });
      push.notify([bob], hex("a"), "message");
      await settle();
      assert.equal(calls.length, 4);
      assert.deepEqual(subs(bob), [fcm("flaky/3"), fcm("ok/4")]);
    },
  );
  await t.test("missing VAPID keys disable push cleanly", async () => {
    const { act, push, calls } = harness({ vapid: false });
    assert.deepEqual(push.config(), { enabled: false });
    assert.equal(act(hex("b"), "push-config", {}).body.enabled, false);
    assert.equal(
      act(hex("b"), "push-subscribe", { endpoint: fcm("x") }).statusCode,
      503,
    );
    push.notify([hex("b")], hex("a"), "message");
    await settle();
    assert.equal(calls.length, 0);
  });
});

// ---- Integration: real relay process, signed requests, mocked push services ----
const dir = mkdtempSync(join(tmpdir(), "quanto-push-")),
  dbPath = join(dir, "relay.sqlite"),
  logPath = join(dir, "push.log");
let origin = "";
let proc: ReturnType<typeof spawn>;
const pushLog = () =>
  existsSync(logPath)
    ? readFileSync(logPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(
          (l) =>
            JSON.parse(l) as {
              url: string;
              method: string;
              headers: Record<string, string>;
              body: string | null;
            },
        )
    : [];
async function until(n: number) {
  for (let i = 0; i < 60 && pushLog().length < n; i++) await settle(50);
  return pushLog();
}
function withProofs(i: Identity, action: string, data: any) {
  if (action === "group-join")
    return {
      ...data,
      proof: sign(i, memberStateBody(data.room, i.card.id, "active")),
    };
  if (action === "group-send") {
    const commit = groupCommit({ test: data.batch });
    return {
      ...data,
      commit,
      commitProof: sign(i, batchBody(data.room, data.batch, commit)),
    };
  }
  return data;
}
async function raw(action: string, body: unknown) {
  const r = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
const post = (i: Identity, action: string, data: unknown) =>
  raw(action, request(i, action, withProofs(i, action, data)));
async function start(env: Record<string, string>) {
  origin = "";
  proc = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--import",
      new URL("./push-fetch-mock.mjs", import.meta.url).href,
      "server/index.ts",
    ],
    {
      env: {
        ...process.env,
        PORT: "0",
        QUANTO_NEW_IDS_PER_IP_HOUR: "100000",
        QUANTO_DB: dbPath,
        QUANTO_PUSH_MOCK_LOG: logPath,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  proc.stdout!.on("data", (x) => {
    const m = x.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
    if (m) origin = m[0];
  });
  let errors = "";
  proc.stderr!.on("data", (x) => (errors += x));
  for (let n = 0; n < 100; n++) {
    try {
      if (origin && (await fetch(origin + "/api/ready")).ok) return;
    } catch {}
    if (proc.exitCode !== null) throw Error(errors);
    await settle(100);
  }
  throw Error(errors || "Relay did not start");
}
async function stop() {
  if (proc && proc.exitCode === null)
    await new Promise<void>((r) => {
      proc.once("exit", () => r());
      proc.kill("SIGTERM");
    });
}

test("push integration: signed actions, DM/group/call wake-ups, 410 cleanup", async (t) => {
  try {
    await start({});
    await t.test(
      "without VAPID keys the public config says disabled",
      async () => {
        assert.deepEqual(
          await (await fetch(origin + "/api/push-config")).json(),
          { enabled: false },
        );
        const z = createIdentity("Disabled relay user");
        assert.equal((await post(z, "register", { card: z.card })).status, 200);
        assert.equal(
          (await post(z, "push-subscribe", { endpoint: fcm("z") })).status,
          503,
        );
      },
    );
    await stop();
    const env = vapidEnv();
    await start(env);
    const [alice, bob, carol, dave, erin] = [
      "Alice",
      "Bob",
      "Carol",
      "Dave",
      "Erin",
    ].map((n) => createIdentity(n + " push test"));
    const everyone = [alice, bob, carol, dave, erin];
    for (const i of everyone) {
      assert.equal((await post(i, "register", { card: i.card })).status, 200);
      assert.equal(
        (await post(i, "allow", { senders: everyone.map((x) => x.card.id) }))
          .status,
        200,
      );
    }
    await t.test(
      "public config exposes only the VAPID public key",
      async () => {
        assert.deepEqual(
          await (await fetch(origin + "/api/push-config")).json(),
          {
            enabled: true,
            key: env.QUANTO_VAPID_PUBLIC,
          },
        );
      },
    );
    await t.test("push actions require a valid account signature", async () => {
      const body = request(bob, "push-subscribe", { endpoint: fcm("bob") });
      assert.equal(
        (await raw("push-subscribe", { ...body, signature: "" })).status,
        401,
      );
      assert.equal(
        (
          await raw("push-subscribe", {
            ...body,
            data: { endpoint: fcm("attacker") },
          })
        ).status,
        401,
        "tampered data",
      );
      assert.equal(
        (await raw("push-subscribe", { ...body, id: alice.card.id })).status,
        401,
        "wrong account",
      );
      assert.equal(
        (await raw("push-mute", { ...body, action: "push-mute" })).status,
        401,
        "action swap",
      );
      assert.equal(
        (
          await raw("push-subscribe", {
            id: bob.card.id,
            action: "push-subscribe",
            data: { endpoint: fcm("x") },
          })
        ).status,
        401,
      );
      assert.equal(
        (
          await post(bob, "push-subscribe", {
            endpoint: "http://fcm.googleapis.com/x",
          })
        ).status,
        400,
      );
      assert.equal((await raw("push-subscribe", body)).status, 200);
      assert.equal(
        (await raw("push-subscribe", body)).status,
        409,
        "nonce replay",
      );
    });
    await t.test(
      "a DM wakes the recipient with an empty push, coalesced",
      async () => {
        const before = pushLog().length;
        const e = await encryptMessage(alice, bob.card, {
          text: "secret DM text",
        });
        assert.equal((await post(alice, "send", { envelope: e })).status, 200);
        const log = await until(before + 1);
        assert.equal(log.length, before + 1);
        const hit = log.at(-1)!;
        assert.equal(hit.url, fcm("bob"));
        assert.equal(hit.method, "POST");
        assert.equal(hit.body, null);
        assert.match(
          hit.headers.authorization,
          /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/,
        );
        assert.equal(hit.headers["content-encoding"], undefined);
        const text = JSON.stringify(log);
        for (const leak of ["secret DM text", alice.card.id, alice.card.name])
          assert.ok(!text.includes(leak));
        const e2 = await encryptMessage(alice, bob.card, { text: "second" });
        assert.equal((await post(alice, "send", { envelope: e2 })).status, 200);
        await settle(400);
        assert.equal(
          pushLog().length,
          before + 1,
          "second DM inside 20 s does not push again",
        );
        const self = await encryptMessage(alice, alice.card, {
          text: "note to self",
        });
        assert.equal(
          (await post(alice, "send", { envelope: self })).status,
          200,
        );
      },
    );
    await t.test(
      "410 from the push service deletes the subscription",
      async () => {
        const gone =
          "https://updates.push.services.mozilla.com/wpush/v2/gone/carol";
        assert.equal(
          (await post(carol, "push-subscribe", { endpoint: gone })).status,
          200,
        );
        const before = pushLog().length;
        const e = await encryptMessage(alice, carol.card, { text: "hi" });
        assert.equal((await post(alice, "send", { envelope: e })).status, 200);
        await until(before + 1);
        await settle(100);
        const db = new DatabaseSync(dbPath);
        try {
          assert.equal(
            (
              db
                .prepare("SELECT count(*) AS n FROM push_subs WHERE owner=?")
                .get(carol.card.id) as any
            ).n,
            0,
          );
          assert.equal(
            (
              db
                .prepare("SELECT count(*) AS n FROM push_subs WHERE owner=?")
                .get(bob.card.id) as any
            ).n,
            1,
          );
        } finally {
          db.close();
        }
      },
    );
    await t.test(
      "muted DM stays silent; calls ring only for offers and despite mute",
      async () => {
        assert.equal(
          (await post(dave, "push-subscribe", { endpoint: fcm("dave") }))
            .status,
          200,
        );
        assert.equal(
          (await post(dave, "push-mute", { chat: alice.card.id, muted: true }))
            .status,
          200,
        );
        assert.deepEqual((await post(dave, "push-config", {})).body.muted, [
          alice.card.id,
        ]);
        let before = pushLog().length;
        const e = await encryptMessage(alice, dave.card, { text: "muted" });
        assert.equal((await post(alice, "send", { envelope: e })).status, 200);
        const signal = await encryptMessage(alice, dave.card, {
          text: "ice candidate",
        });
        assert.equal(
          (await post(alice, "signal", { envelope: signal })).status,
          200,
        );
        await settle(400);
        assert.equal(
          pushLog().length,
          before,
          "muted DM and non-ringing signal do not push",
        );
        const offer = await encryptMessage(alice, dave.card, { text: "offer" });
        assert.equal(
          (await post(alice, "signal", { envelope: offer, ring: true })).status,
          200,
        );
        const log = await until(before + 1);
        assert.equal(log.length, before + 1);
        assert.equal(log.at(-1)!.url, fcm("dave"));
        assert.equal(log.at(-1)!.headers.ttl, "45");
        const peek = await raw("push-peek", { endpoint: fcm("dave") });
        assert.deepEqual(peek.body, { kind: "call" });
        assert.deepEqual(
          (await raw("push-peek", { endpoint: fcm("dave") })).body,
          { kind: "message" },
        );
        // Global pause on Bob silences even a call.
        assert.equal(
          (await post(bob, "push-mute", { chat: "*", muted: true })).status,
          200,
        );
        before = pushLog().length;
        const ring = await encryptMessage(carol, bob.card, { text: "offer" });
        assert.equal(
          (await post(carol, "signal", { envelope: ring, ring: true })).status,
          200,
        );
        await settle(400);
        assert.equal(pushLog().length, before);
        assert.equal(
          (await post(bob, "push-mute", { chat: "*", muted: false })).status,
          200,
        );
      },
    );
    await t.test(
      "a group message wakes every other joined member, not the sender",
      async () => {
        assert.equal(
          (
            await post(erin, "push-subscribe", {
              endpoint: "https://web.push.apple.com/erin",
            })
          ).status,
          200,
        );
        const manifest = createGroup(erin, "Push group", [
          carol.card.id,
          dave.card.id,
        ]);
        assert.equal((await post(erin, "group-create", manifest)).status, 200);
        assert.equal(
          (await post(dave, "group-join", { room: manifest.id })).status,
          200,
        );
        // Carol stays invited: no copy, no push. (Dave muted only Alice; his message window is clear.)
        const before = pushLog().length;
        const batch = crypto.randomUUID();
        const envelopes = await Promise.all(
          [erin, dave].map((i) =>
            encryptMessage(erin, i.card, { text: "group secret" }),
          ),
        );
        assert.equal(
          (
            await post(erin, "group-send", {
              room: manifest.id,
              batch,
              envelopes,
            })
          ).status,
          200,
        );
        const log = await until(before + 1);
        await settle(300);
        const sent = pushLog()
          .slice(before)
          .map((x) => x.url);
        assert.deepEqual(sent, [fcm("dave")]);
        // A second group message inside Dave's 20 s window is held (one trailing push later).
        const again = await Promise.all(
          [erin, dave].map((i) =>
            encryptMessage(erin, i.card, { text: "again" }),
          ),
        );
        assert.equal(
          (
            await post(erin, "group-send", {
              room: manifest.id,
              batch: crypto.randomUUID(),
              envelopes: again,
            })
          ).status,
          200,
        );
        await settle(300);
        assert.equal(pushLog().length, before + 1);
        assert.ok(!JSON.stringify(log).includes("group secret"));
      },
    );
    await t.test("unsubscribe removes this device", async () => {
      assert.equal(
        (await post(bob, "push-unsubscribe", { endpoint: fcm("bob") })).status,
        200,
      );
      assert.equal((await post(bob, "push-config", {})).body.devices, 0);
    });
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
