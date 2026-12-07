/**
 * Web Push for Quanto (RFC 8030 + VAPID, RFC 8292), contentless by design.
 *
 * The relay never sends a payload: no message text, sender, group name or kind travels
 * through the browser vendor's push service. The service worker learns only "something
 * arrived" and, via the endpoint-keyed `push-peek`, whether a call is ringing.
 * Vendor push services still observe that and when an alert was sent to a device.
 */
import type { DatabaseSync } from "node:sqlite";
import type { Response } from "express";
import {
  createPrivateKey,
  createPublicKey,
  sign as ecSign,
  verify as ecVerify,
  type KeyObject,
} from "node:crypto";
import type { RequestBody } from "../src/crypto.ts";

export const pushActions = [
  "push-config",
  "push-subscribe",
  "push-unsubscribe",
  "push-mute",
];
export const PUSH_LIMITS = {
  subscriptions: 5,
  mutes: 500,
  endpoint: 1000,
  windowMs: 20000,
  callRepeatMs: 5000,
  callPeekMs: 45000,
  inflight: 256,
  /** Cached VAPID tokens (one per push-service origin). */
  tokens: 64,
};
// Only real browser push services. Anything else would turn the relay into an
// open POST proxy towards arbitrary hosts (including its own loopback services).
// Exact host names, not whole provider domains: *.googleapis.com also covers hosts that
// serve user content. Redirects are never followed (see deliver).
export const PUSH_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge (Chromium), Brave, Opera, Samsung Internet
  "android.googleapis.com", // older Chromium builds
  "updates.push.services.mozilla.com", // Firefox
  "web.push.apple.com", // Safari (macOS, iOS/iPadOS home-screen apps)
];
// Windows Notification Service uses per-region hosts (wns2-xxx.notify.windows.com).
export const PUSH_HOST_SUFFIXES = [".notify.windows.com"];
export type PushKind = "message" | "call";
export type Vapid = { publicKey: string; key: KeyObject; subject: string };

export function pushSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, owner TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS push_owner ON push_subs(owner, seen);
 CREATE TABLE IF NOT EXISTS push_mutes(owner TEXT NOT NULL, chat TEXT NOT NULL, PRIMARY KEY(owner, chat));`);
}

export function validEndpoint(x: unknown): x is string {
  if (typeof x !== "string" || !x || x.length > PUSH_LIMITS.endpoint)
    return false;
  let u: URL;
  try {
    u = new URL(x);
  } catch {
    return false;
  }
  return (
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.port &&
    (PUSH_HOSTS.includes(u.hostname) ||
      PUSH_HOST_SUFFIXES.some(
        (h) =>
          u.hostname.endsWith(h) &&
          /^[a-z0-9-]+$/.test(u.hostname.slice(0, -h.length)),
      ))
  );
}

/** A chat key: a contact's account id, a group id, or "*" for every chat. */
export const validChat = (x: unknown): x is string =>
  typeof x === "string" &&
  (x === "*" || /^[a-f0-9]{64}$/.test(x) || /^[a-f0-9-]{36}$/.test(x));

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** Reads QUANTO_VAPID_*; returns null (push disabled) if anything is missing or inconsistent. */
export function loadVapid(
  env: Record<string, string | undefined> = process.env,
  log: (m: string) => void = (m) => console.error(m),
): Vapid | null {
  const pub = env.QUANTO_VAPID_PUBLIC?.trim(),
    priv = env.QUANTO_VAPID_PRIVATE?.trim(),
    subject = env.QUANTO_VAPID_SUBJECT?.trim();
  if (!pub && !priv && !subject) return null;
  try {
    if (!pub || !priv || !subject)
      throw Error("all three variables are required");
    if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject))
      throw Error("subject must be a mailto: or https: URL");
    const raw = Buffer.from(pub, "base64url"),
      d = Buffer.from(priv, "base64url");
    if (raw.length !== 65 || raw[0] !== 4 || d.length !== 32)
      throw Error(
        "expected a 65-byte uncompressed P-256 public key and 32-byte private key",
      );
    const jwk = {
      kty: "EC",
      crv: "P-256",
      x: b64u(raw.subarray(1, 33)),
      y: b64u(raw.subarray(33)),
    };
    const key = createPrivateKey({
      key: { ...jwk, d: b64u(d) },
      format: "jwk",
    });
    // Prove the pair matches: sign with the private key, verify with the advertised public key.
    const probe = Buffer.from("quanto-vapid-check");
    const ok = ecVerify(
      "sha256",
      probe,
      {
        key: createPublicKey({ key: jwk, format: "jwk" }),
        dsaEncoding: "ieee-p1363",
      },
      ecSign("sha256", probe, { key, dsaEncoding: "ieee-p1363" }),
    );
    if (!ok) throw Error("public key does not match private key");
    return { publicKey: b64u(raw), key, subject };
  } catch (e) {
    log(
      "Quanto push disabled: invalid VAPID configuration (" +
        (e as Error).message +
        ").",
    );
    return null;
  }
}

/** ES256 VAPID JWT for one push-service origin (RFC 8292 section 2). */
export function vapidToken(v: Vapid, audience: string, now = Date.now()) {
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" })),
    body = b64u(
      JSON.stringify({
        aud: audience,
        exp: Math.floor(now / 1000) + 12 * 3600,
        sub: v.subject,
      }),
    );
  const sig = ecSign("sha256", Buffer.from(head + "." + body), {
    key: v.key,
    dsaEncoding: "ieee-p1363",
  });
  return head + "." + body + "." + b64u(sig);
}

type Options = {
  vapid: Vapid | null;
  fetch?: typeof fetch;
  windowMs?: number;
  now?: () => number;
};

export function createPush(db: DatabaseSync, opts: Options) {
  const vapid = opts.vapid,
    now = opts.now || Date.now,
    windowMs = opts.windowMs ?? PUSH_LIMITS.windowMs;
  const send: typeof fetch =
    opts.fetch || ((url, init) => globalThis.fetch(url, init));
  // Leading push, then at most one trailing push when the window closes, per recipient.
  const recent = new Map<
    string,
    { last: number; timer?: ReturnType<typeof setTimeout> }
  >();
  const rang = new Map<string, number>(); // caller->recipient, damps repeated rings
  const ringing = new Map<string, number>(); // endpoint -> time of last call push
  const tokens = new Map<string, { token: string; until: number }>();
  let inflight = 0;
  const q = {
    subs: db.prepare("SELECT endpoint FROM push_subs WHERE owner=?"),
    muted: db.prepare(
      "SELECT 1 AS m FROM push_mutes WHERE owner=? AND (chat=? OR chat='*')",
    ),
    paused: db.prepare(
      "SELECT 1 AS m FROM push_mutes WHERE owner=? AND chat='*'",
    ),
    drop: db.prepare("DELETE FROM push_subs WHERE endpoint=?"),
  };
  // VAPID tokens per push-service origin. Bounded: expired entries go first, then the oldest.
  const token = (audience: string) => {
    const t = now(),
      hit = tokens.get(audience);
    if (hit && hit.until > t) return hit.token;
    tokens.delete(audience);
    if (tokens.size >= PUSH_LIMITS.tokens) {
      for (const [k, v] of tokens) if (v.until <= t) tokens.delete(k);
      while (tokens.size >= PUSH_LIMITS.tokens)
        tokens.delete(tokens.keys().next().value!);
    }
    const fresh = vapidToken(vapid!, audience, t);
    tokens.set(audience, { token: fresh, until: t + 3600000 });
    return fresh;
  };
  async function deliver(owner: string, kind: PushKind) {
    if (!vapid || q.paused.get(owner)) return;
    const subs = q.subs.all(owner) as { endpoint: string }[];
    await Promise.all(
      subs.map(async ({ endpoint }) => {
        if (inflight >= PUSH_LIMITS.inflight) return;
        inflight++;
        try {
          if (kind === "call") ringing.set(endpoint, now());
          // No body: Content-Length 0, nothing for the push service to read.
          const r = await send(endpoint, {
            method: "POST",
            headers: {
              TTL: kind === "call" ? "45" : "43200",
              Urgency: "high",
              Topic: kind,
              Authorization:
                "vapid t=" +
                token(new URL(endpoint).origin) +
                ", k=" +
                vapid.publicKey,
            },
            signal: AbortSignal.timeout(10000),
            // A redirect from a push host must not steer this POST anywhere else (SSRF).
            redirect: "error",
          });
          // Gone or unknown subscriptions are deleted; other failures are left for next time.
          if (r.status === 404 || r.status === 410) q.drop.run(endpoint);
          await r.body?.cancel().catch(() => {});
        } catch {
        } finally {
          inflight--;
        }
      }),
    );
  }
  const fire = (owner: string, kind: PushKind) =>
    void deliver(owner, kind).catch(() => {});
  function prune(t: number) {
    if (recent.size > 5000)
      for (const [k, v] of recent)
        if (!v.timer && t - v.last > windowMs) recent.delete(k);
    if (rang.size > 5000)
      for (const [k, v] of rang)
        if (t - v > PUSH_LIMITS.callRepeatMs) rang.delete(k);
    if (ringing.size > 5000)
      for (const [k, v] of ringing)
        if (t - v > PUSH_LIMITS.callPeekMs) ringing.delete(k);
  }
  function wake(owner: string, chat: string, kind: PushKind) {
    const t = now();
    prune(t);
    if (kind === "call") {
      // Calls are never coalesced with messages and ignore per-chat mute (only the global pause).
      if (q.paused.get(owner)) return;
      const key = chat + ">" + owner;
      if (t - (rang.get(key) ?? -Infinity) < PUSH_LIMITS.callRepeatMs) return;
      rang.set(key, t);
      return fire(owner, "call");
    }
    if (q.muted.get(owner, chat)) return;
    const s = recent.get(owner);
    if (!s || t - s.last >= windowMs) {
      recent.set(owner, { last: t });
      return fire(owner, "message");
    }
    if (s.timer) return;
    const timer: any = setTimeout(
      () => {
        s.timer = undefined;
        s.last = now();
        fire(owner, "message");
      },
      s.last + windowMs - t,
    );
    timer.unref?.();
    s.timer = timer;
  }
  /** Fire-and-forget: returns immediately; sends happen after the current request finishes. */
  function notify(recipients: string[], chat: string, kind: PushKind) {
    if (!vapid || !recipients.length) return;
    setImmediate(() => {
      for (const r of new Set(recipients))
        try {
          wake(r, chat, kind);
        } catch {}
    });
  }
  /** Service-worker query, keyed by the secret endpoint: is a call ringing on this device? */
  function peek(endpoint: unknown): { kind: PushKind } {
    if (typeof endpoint !== "string") return { kind: "message" };
    const t = ringing.get(endpoint);
    if (t !== undefined && now() - t < PUSH_LIMITS.callPeekMs) {
      ringing.delete(endpoint);
      return { kind: "call" };
    }
    return { kind: "message" };
  }
  const config = () =>
    vapid ? { enabled: true, key: vapid.publicKey } : { enabled: false };
  function action(b: RequestBody, res: Response) {
    const d = (b.data || {}) as Record<string, unknown>;
    if (b.action === "push-config")
      return res.json({
        ...config(),
        muted: (
          db
            .prepare(
              "SELECT chat FROM push_mutes WHERE owner=? AND chat<>'*' ORDER BY chat",
            )
            .all(b.id) as { chat: string }[]
        ).map((r) => r.chat),
        paused: !!q.paused.get(b.id),
        devices: (
          db
            .prepare("SELECT count(*) AS n FROM push_subs WHERE owner=?")
            .get(b.id) as {
            n: number;
          }
        ).n,
      });
    if (b.action === "push-subscribe") {
      if (!vapid)
        return res
          .status(503)
          .json({ error: "Notifications are not enabled on this relay." });
      if (!validEndpoint(d.endpoint))
        return res.status(400).json({
          error:
            "Invalid push subscription. Use a browser push service endpoint.",
        });
      const t = now();
      db.exec("BEGIN");
      try {
        // One endpoint belongs to one account: re-subscribing after switching accounts moves it.
        db.prepare(
          `INSERT INTO push_subs(endpoint,owner,created,seen) VALUES(?,?,?,?)
           ON CONFLICT(endpoint) DO UPDATE SET owner=excluded.owner, seen=excluded.seen`,
        ).run(d.endpoint, b.id, t, t);
        // Oldest device beyond the cap is forgotten rather than locking the user out.
        db.prepare(
          `DELETE FROM push_subs WHERE owner=? AND endpoint NOT IN
           (SELECT endpoint FROM push_subs WHERE owner=? ORDER BY seen DESC, created DESC LIMIT ?)`,
        ).run(b.id, b.id, PUSH_LIMITS.subscriptions);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return res.json({ ok: true });
    }
    if (b.action === "push-unsubscribe") {
      if (
        typeof d.endpoint !== "string" ||
        d.endpoint.length > PUSH_LIMITS.endpoint
      )
        return res.status(400).json({ error: "Invalid push subscription." });
      db.prepare("DELETE FROM push_subs WHERE endpoint=? AND owner=?").run(
        d.endpoint,
        b.id,
      );
      return res.json({ ok: true });
    }
    if (b.action === "push-mute") {
      if (!validChat(d.chat) || typeof d.muted !== "boolean" || d.chat === b.id)
        return res.status(400).json({ error: "Invalid mute request." });
      if (d.muted) {
        const n = (
          db
            .prepare("SELECT count(*) AS n FROM push_mutes WHERE owner=?")
            .get(b.id) as {
            n: number;
          }
        ).n;
        if (
          n >= PUSH_LIMITS.mutes &&
          !db
            .prepare("SELECT 1 FROM push_mutes WHERE owner=? AND chat=?")
            .get(b.id, d.chat)
        )
          return res
            .status(507)
            .json({ error: "Muted chat capacity reached." });
        db.prepare(
          "INSERT OR IGNORE INTO push_mutes(owner,chat) VALUES(?,?)",
        ).run(b.id, d.chat);
      } else
        db.prepare("DELETE FROM push_mutes WHERE owner=? AND chat=?").run(
          b.id,
          d.chat,
        );
      return res.json({ ok: true });
    }
    return res.status(404).json({ error: "Unknown action." });
  }
  /** Drops subscriptions and mutes of accounts the relay has pruned. */
  function sweep() {
    db.exec(
      "DELETE FROM push_subs WHERE owner NOT IN (SELECT id FROM accounts); DELETE FROM push_mutes WHERE owner NOT IN (SELECT id FROM accounts)",
    );
  }
  function stop() {
    for (const v of recent.values()) if (v.timer) clearTimeout(v.timer);
    recent.clear();
  }
  return {
    enabled: !!vapid,
    config,
    action,
    notify,
    peek,
    sweep,
    stop,
    /** Cached VAPID tokens (bounded by PUSH_LIMITS.tokens). */
    tokenCount: () => tokens.size,
  };
}
