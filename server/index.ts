import {
  loginSchema,
  loginRoutes,
  loginActions,
  accountAction,
} from "./login.ts";
import express from "express";
import { channelSchema, channelActions, channels } from "./channels.ts";
import { receiptSchema, receiptActions, receipts } from "./receipts.ts";
import { socialSchema, socialActions, social } from "./social.ts";
import { deliverGroup } from "./social.ts";
import {
  extras,
  extrasActions,
  extrasSchema,
  extrasTick,
  expiresOK,
  typingFor,
  canMessage,
  wake,
  waitFor,
  waitMs,
} from "./extras.ts";
import { pushSchema, pushActions, createPush, loadVapid } from "./push.ts";
import { rpcActions, chainRpc } from "./rpc.ts";
import { clientIp } from "./net.ts";
import { totalsSchema, tableBytes, senderTotal, topSender, type Tracked } from "./totals.ts";
import { socialSweep } from "./social.ts";
import { createServer } from "node:http";
import {
  BlobStore,
  blobConfig,
  blobActions,
  blobRoute,
  detachChunk,
} from "./blobs.ts";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  validateCard,
  verifyRequest,
  verifyEnvelope,
  canonical,
  type Card,
  type RequestBody,
  type Envelope,
} from "../src/crypto.ts";

process.umask(0o077);
mkdirSync("data", { recursive: true });
const db = new DatabaseSync(process.env.QUANTO_DB || "data/quanto.sqlite");
db.exec(
  "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, card TEXT NOT NULL); CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, envelope TEXT NOT NULL); CREATE INDEX IF NOT EXISTS msg_sender ON messages(sender, seq); CREATE INDEX IF NOT EXISTS msg_recipient ON messages(recipient, seq);",
);
db.exec(
  "CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS permissions (owner TEXT NOT NULL, sender TEXT NOT NULL, PRIMARY KEY(owner,sender));",
);
db.exec(
  "CREATE TABLE IF NOT EXISTS blocks (owner TEXT NOT NULL, sender TEXT NOT NULL, PRIMARY KEY(owner,sender))",
);
// Additive migrations: byte sizes for fair eviction and last-seen times for pruning.
for (const sql of [
  "ALTER TABLE messages ADD COLUMN size INTEGER",
  "ALTER TABLE accounts ADD COLUMN seen INTEGER",
])
  try {
    db.exec(sql);
  } catch {}
db.exec(
  "UPDATE messages SET size=length(envelope) WHERE size IS NULL; CREATE INDEX IF NOT EXISTS msg_pair ON messages(sender, recipient, seq)",
);
db.prepare("UPDATE accounts SET seen=? WHERE seen IS NULL").run(Date.now());
loginSchema(db);
socialSchema(db);
channelSchema(db);
receiptSchema(db);
extrasSchema(db);
pushSchema(db);
totalsSchema(db);
// Contentless Web Push; disabled cleanly unless QUANTO_VAPID_* are all set and valid.
const push = createPush(db, { vapid: loadVapid() });
db.exec(
  "CREATE TABLE IF NOT EXISTS handles (handle TEXT PRIMARY KEY, owner TEXT NOT NULL UNIQUE)",
);
/** A nonce already used by this identity. Checked before any signature work (replays are free to send). */
function nonceSeen(id: string, nonce: unknown) {
  return (
    typeof nonce === "string" &&
    !!db.prepare("SELECT 1 FROM nonces WHERE nonce=?").get(id + ":" + nonce)
  );
}
function acceptNonce(id: string, nonce: string) {
  const k = id + ":" + nonce;
  try {
    db.prepare("INSERT INTO nonces(nonce,expires) VALUES (?,?)").run(
      k,
      Date.now() + 180000,
    );
    return true;
  } catch {
    return false;
  }
}
db.exec(
  "CREATE TABLE IF NOT EXISTS rate_limits (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL)",
);
// Authenticated budgets survive restarts and never depend on spoofable proxy headers.
const NEW_CHATS_PER_DAY = Number(process.env.QUANTO_NEW_CHATS_PER_DAY) || 30;
function budget(bucket: string, limit: number, window = 60000) {
  const now = Date.now();
  const row = db
    .prepare(
      `INSERT INTO rate_limits(bucket,count,expires) VALUES (?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET
      count=CASE WHEN expires<=? THEN 1 ELSE count+1 END,
      expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END
    RETURNING count,expires`,
    )
    .get(bucket, now + window, now, now) as { count: number; expires: number };
  return {
    allowed: row.count <= limit,
    retry: Math.max(1, Math.ceil((row.expires - now) / 1000)),
  };
}
const blobStore = new BlobStore(db, blobConfig(), budget);
const env = (k: string, d: number) => {
  const n = Number(process.env[k]);
  return Number.isFinite(n) && n > 0 ? n : d;
};
const LIMITS = {
  perIp: env("QUANTO_IP_PER_MINUTE", 6000),
  global: env("QUANTO_GLOBAL_PER_MINUTE", 30000),
  /** Failed or replayed signed requests per (address, identity) per minute. */
  authFail: env("QUANTO_AUTH_FAIL_PER_MINUTE", 30),
  /** Signed bytes one address may make the relay verify per minute (ML-DSA over canonical JSON). */
  verifyBytesPerIp: env("QUANTO_VERIFY_BYTES_PER_IP_MINUTE", 64 * 1024 * 1024),
  /** Concurrent request bodies above the small limit per address (slow-body memory). */
  largeBodiesPerIp: env("QUANTO_LARGE_BODIES_PER_IP", 8),
  requestTimeoutMs: env("QUANTO_REQUEST_TIMEOUT_MS", 30000),
  headersTimeoutMs: env("QUANTO_HEADERS_TIMEOUT_MS", 20000),
  newIdsPerIpHour: env("QUANTO_NEW_IDS_PER_IP_HOUR", 30),
  newIdsPerMinute: env("QUANTO_NEW_IDS_PER_MINUTE", 60),
  // No global identity ceiling by default (a fixed cap could be filled and close sign-up for
  // good); per-address and per-minute admission bound growth. Set this for a hard ceiling.
  maxIdentities: env("QUANTO_MAX_IDENTITIES", Infinity),
  pairMessages: env("QUANTO_PAIR_MESSAGES", 3000),
  pairBytes: env("QUANTO_PAIR_BYTES", 25000000),
  senderBytes: env("QUANTO_SENDER_BYTES", 50000000),
  totalBytes: env("QUANTO_MESSAGE_BYTES", 1500000000),
  clockSkewMs: 900000,
};
// Client address: right-most X-Forwarded-For entry, trusted only from Caddy on 127.0.0.1 (net.ts).
export { clientIp };
/** Keeps the newest rows matching `where` within count/byte limits; deletes older ones. */
export function trim(
  table: string,
  where: string,
  params: (string | number)[],
  maxRows: number,
  maxBytes: number,
) {
  const rows = db
    .prepare(`SELECT seq,size FROM ${table} WHERE ${where} ORDER BY seq DESC`)
    .all(...params) as { seq: number; size: number }[];
  let n = 0,
    bytes = 0;
  for (const r of rows) {
    n++;
    bytes += r.size || 0;
    if (n > maxRows || bytes > maxBytes) {
      db.prepare(`DELETE FROM ${table} WHERE (${where}) AND seq<=?`).run(
        ...params,
        r.seq,
      );
      return;
    }
  }
}
/**
 * When total storage is over budget, evict the oldest rows of whichever sender stores the most.
 * Totals come from the trigger-maintained counters (totals.ts), not a scan per send.
 */
export function fairEvict(table: string, maxBytes: number) {
  for (let guard = 0; guard < 10000; guard++) {
    if (tableBytes(db, table as Tracked) <= maxBytes) return;
    const top = topSender(db, table as Tracked);
    if (!top) return;
    const oldest = db
      .prepare(`SELECT seq FROM ${table} WHERE sender=? ORDER BY seq LIMIT 50`)
      .all(top) as { seq: number }[];
    if (!oldest.length) return;
    for (const r of oldest) {
      db.prepare(`DELETE FROM ${table} WHERE seq=?`).run(r.seq);
    }
  }
}
export const freshTime = (t: unknown) =>
  Number.isSafeInteger(t) &&
  Math.abs(Date.now() - (t as number)) <= LIMITS.clockSkewMs;
function accountBudget(id: string, action: string, res: express.Response) {
  const result = budget(
    "account:" + id + ":" + action,
    action === "sync" ||
      action === "signals" ||
      action === "read-receipts" ||
      action === "groups" ||
      action === "group-sync"
      ? 180
      : action === "send"
        ? 60
        : action === "blob-put" || action === "blob-get"
          ? blobStore.cfg.requestsPerMinute
        : action === "rtc-config"
          ? 10
          : action === "chain-rpc"
            ? Number(process.env.QUANTO_RPC_PER_ACCOUNT_MINUTE) || 120
            : 30,
  );
  if (!result.allowed) res.setHeader("Retry-After", result.retry);
  return result.allowed;
}
/**
 * True if `from` may contact `to` without spending a new-chat slot (contact or an existing
 * conversation); otherwise spends one of the sender's daily new-chat slots. Also charged for
 * group invitations to strangers.
 */
function newChatAllowed(from: string, to: string) {
  if (from === to) return true;
  if (
    db
      .prepare("SELECT owner FROM permissions WHERE owner=? AND sender=?")
      .get(to, from) ||
    db
      .prepare(
        "SELECT 1 FROM messages WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?) LIMIT 1",
      )
      .get(from, to, to, from)
  )
    return true;
  return budget("newchat:" + from, NEW_CHATS_PER_DAY, 86400000).allowed;
}
/** Stores a verified direct message. Scheduled deliveries skip the clock check (time = due time). */
function deliverDm(
  e: Envelope,
  expires?: number,
  scheduled = false,
  silent = false,
) {
  if (!db.prepare("SELECT id FROM accounts WHERE id=?").get(e.to))
    return {
      status: 404,
      error: "Your contact has not registered with this relay yet.",
    };
  if (e.from !== e.to && !canMessage(db, e.to, e.from))
    return {
      status: 403,
      error:
        "This person only accepts messages from their contacts. Ask them to add you.",
    };
  // Strangers may start a limited number of new conversations per day (anti-spam).
  if (!newChatAllowed(e.from, e.to))
    return {
      status: 429,
      error: "You have started too many new chats today. Try again tomorrow.",
    };
  if (
    db
      .prepare(
        "SELECT owner FROM blocks WHERE (owner=? AND sender=?) OR (owner=? AND sender=?)",
      )
      .get(e.to, e.from, e.from, e.to)
  )
    return { status: 403, error: "This conversation is blocked." };
  const previous = db
    .prepare("SELECT envelope FROM messages WHERE id=?")
    .get(e.id) as { envelope: string } | undefined;
  if (previous) {
    if (canonical(JSON.parse(previous.envelope)) !== canonical(e))
      return {
        status: 409,
        error: "Message ID already belongs to a different message.",
      };
    return { status: 200 };
  }
  if (!scheduled && !freshTime(e.time))
    return {
      status: 400,
      error:
        "Message time is too far from relay time. Check this device's clock and send again.",
    };
  // Rolling retention instead of a permanent cap: each conversation keeps its newest
  // messages, each sender's stored outbox is bounded, and if the relay is full the
  // largest sender loses their oldest messages first. Nobody can lock another user out.
  const encoded = JSON.stringify(e);
  db.exec("BEGIN");
  try {
    db.prepare(
      "INSERT INTO messages(id,sender,recipient,envelope,size,expires) VALUES (?,?,?,?,?,?)",
    ).run(e.id, e.from, e.to, encoded, encoded.length, expires ?? null);
    trim(
      "messages",
      "(sender=? AND recipient=?) OR (sender=? AND recipient=?)",
      [e.from, e.to, e.to, e.from],
      LIMITS.pairMessages,
      LIMITS.pairBytes,
    );
    // Only walk the sender's rows when the running total says the outbox is over budget.
    if (senderTotal(db, "messages", e.from) > LIMITS.senderBytes)
      trim("messages", "sender=?", [e.from], 1e9, LIMITS.senderBytes);
    fairEvict("messages", LIMITS.totalBytes);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  if (e.from !== e.to && !silent) push.notify([e.to], e.from, "message");
  wake("u:" + e.to);
  wake("u:" + e.from);
  return { status: 200 };
}
const ticker = setInterval(() => {
  try {
    extrasTick(db, {
      dm: deliverDm,
      group: (sender, card, d, scheduled) =>
        deliverGroup(
          db,
          { trim, fairEvict, freshTime, notify: push.notify },
          sender,
          card,
          d,
          scheduled,
        ),
    });
  } catch (err) {
    console.error("extras tick failed:", (err as Error).message);
  }
}, 5000);
ticker.unref();
const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Permissions-Policy",
    "camera=(self), microphone=(self), geolocation=()",
  );
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' wss://*.web.telegram.org; media-src 'self' blob:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  if (req.path.startsWith("/api")) res.setHeader("Cache-Control", "no-store");
  const origin = req.get("origin");
  const allowed = (
    process.env.QUANTO_ORIGINS ||
    process.env.QUANTO_ORIGIN ||
    ""
  )
    .split(",")
    .filter(Boolean);
  // Installed apps (the iPhone app runs at capacitor://localhost) call the API cross-origin.
  // Only origins listed in QUANTO_APP_ORIGINS get CORS answers; every request stays signed.
  const apps = (process.env.QUANTO_APP_ORIGINS || "").split(",").filter(Boolean);
  if (origin && apps.includes(origin) && req.path.startsWith("/api/")) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Expose-Headers", "Retry-After");
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Max-Age", "600");
      return res.status(204).end();
    }
    return next();
  }
  if (
    origin &&
    origin !== "http://" + req.get("host") &&
    !allowed.includes(origin)
  )
    return res.status(403).json({ error: "Origin not allowed." });
  next();
});
const rates = new Map<string, { count: number; until: number }>();
const cleaner = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rates) if (v.until < now) rates.delete(k);
  db.prepare("DELETE FROM nonces WHERE expires<?").run(now);
  db.prepare("DELETE FROM rate_limits WHERE expires<=?").run(now);
  db.prepare("DELETE FROM signals WHERE expires<=?").run(now);
  blobStore.sweep(now);
  if (now - lastPrune > 600000) {
    lastPrune = now;
    db.prepare(
      `DELETE FROM accounts WHERE seen<? AND
        NOT EXISTS (SELECT 1 FROM handles WHERE owner=accounts.id) AND
        NOT EXISTS (SELECT 1 FROM logins WHERE owner=accounts.id) AND
        NOT EXISTS (SELECT 1 FROM messages WHERE sender=accounts.id OR recipient=accounts.id) AND
        NOT EXISTS (SELECT 1 FROM permissions WHERE owner=accounts.id OR sender=accounts.id) AND
        NOT EXISTS (SELECT 1 FROM room_members WHERE identity=accounts.id) AND
        NOT EXISTS (SELECT 1 FROM channels WHERE owner=accounts.id) AND
        NOT EXISTS (SELECT 1 FROM channel_members WHERE member=accounts.id)`,
    ).run(now - 86400000);
    push.sweep();
    // Expired invitations, then groups nobody is active in any more.
    socialSweep(db, now);
  }
}, 30000);
let lastPrune = 0;
cleaner.unref();
app.use("/api", (req, res, next) => {
  // A bounded process-wide admission guard protects signature verification work.
  // Caddy/Vercel share a peer address; it must not be treated as an individual user.
  if (req.method === "GET" && ["/health", "/ready"].includes(req.path))
    return next();
  // Per-address admission: one client flooding the relay only throttles itself. A higher
  // process-wide backstop protects the VPS from distributed floods.
  const now = Date.now(),
    over = (key: string, limit: number) => {
      const v = rates.get(key);
      if (v && v.until > now) return ++v.count > limit;
      rates.set(key, { count: 1, until: now + 60000 });
      return false;
    };
  const ip = clientIp(req);
  res.locals.ip = ip;
  if (over("ip:" + ip, LIMITS.perIp) || over("admission", LIMITS.global))
    return res
      .status(429)
      .set("Retry-After", "60")
      .json({ error: "Relay is busy. Try again shortly." });
  next();
});
/**
 * Failed signatures and replays are counted per (address, identity): a flood naming one
 * identity from one address locks only that pair, never everyone behind a shared address.
 */
const authKey = (ip: string, id: string) => "authfail:" + ip + ":" + id;
const failedAuth = (ip: string, id: string) => {
  const key = authKey(ip, id),
    now = Date.now(),
    v = rates.get(key);
  if (v && v.until > now) v.count++;
  else rates.set(key, { count: 1, until: now + 60000 });
};
const authLocked = (ip: string, id: string) => {
  const v = rates.get(authKey(ip, id));
  return !!v && v.until > Date.now() && v.count >= LIMITS.authFail;
};
/**
 * Request bytes one address may make the relay parse and verify per minute (canonical JSON plus
 * ML-DSA cost ~40-80 ms of CPU per MB). Charged from Content-Length before the body is read, so
 * replays and bad signatures pay too. File chunks are exempt (hashed, never signature-checked).
 */
const verifyAllowed = (ip: string, bytes: number) => {
  const key = "verify-bytes:" + ip,
    now = Date.now(),
    v = rates.get(key);
  if (!v || v.until <= now) {
    rates.set(key, { count: bytes, until: now + 60000 });
    return bytes <= LIMITS.verifyBytesPerIp;
  }
  v.count += bytes;
  return v.count <= LIMITS.verifyBytesPerIp;
};
// Per-action body limits. Everything defaults to 64 KB; only actions that carry ciphertext,
// vaults or file chunks get more. Bodies are buffered before authentication, so this also
// bounds what an anonymous client can make the relay hold and parse.
const KB = 1024,
  MB = 1024 * 1024;
const SMALL_BODY = 64 * KB;
export const BODY_LIMITS: Record<string, number> = {
  // Encrypted accounts can exceed 1 MB with many contacts.
  "account-enroll": 5 * MB,
  "account-save": 5 * MB,
  "account-password": 5 * MB,
  // Group/channel fan-out to many members with attachments.
  "group-send": 2.5 * MB,
  "group-schedule": 2.5 * MB,
  "channel-post": 2.5 * MB,
  // One base64 file chunk (1 MiB + 28 bytes) plus the signed request.
  "blob-put": 2 * MB,
  // One envelope: two boxes of up to 500,000 characters.
  send: 1 * MB,
  schedule: 1 * MB,
  signal: 96 * KB,
};
const bodyBytes = Symbol("bodyBytes");
const parsers = new Map<number, express.RequestHandler>();
for (const limit of new Set([SMALL_BODY, ...Object.values(BODY_LIMITS)]))
  parsers.set(
    limit,
    express.json({
      limit,
      verify: (req, _res, buf) => {
        (req as any)[bodyBytes] = buf.length;
      },
    }),
  );
const largeInFlight = new Map<string, number>();
app.use((req, res, next) => {
  const action = req.path.replace(/^\/api\//, "");
  const limit = Object.hasOwn(BODY_LIMITS, action) ? BODY_LIMITS[action] : SMALL_BODY;
  if (req.method === "POST" && action !== "blob-put") {
    const declared = Number(req.headers["content-length"]);
    const charge =
      Number.isSafeInteger(declared) && declared >= 0 ? Math.min(declared, limit) : limit;
    // Rejected before the body is read: no parse and no signature work for it.
    if (!verifyAllowed((res.locals.ip as string) || clientIp(req), charge))
      return res
        .status(429)
        .set("Retry-After", "60")
        .json({ error: "Relay is busy. Try again shortly." });
  }
  if (limit > SMALL_BODY && req.method === "POST") {
    // Slow-body guard: each address may stream only a few large bodies at once.
    const ip = (res.locals.ip as string) || clientIp(req);
    const n = largeInFlight.get(ip) || 0;
    if (n >= LIMITS.largeBodiesPerIp)
      return res
        .status(429)
        .set("Retry-After", "5")
        .json({ error: "Too many large requests at once. Try again shortly." });
    largeInFlight.set(ip, n + 1);
    let done = false;
    const release = () => {
      if (done) return;
      done = true;
      const m = (largeInFlight.get(ip) || 1) - 1;
      if (m > 0) largeInFlight.set(ip, m);
      else largeInFlight.delete(ip);
    };
    res.once("finish", release);
    res.once("close", release);
  }
  return parsers.get(limit)!(req, res, next);
});
app.get("/api/health", (_req, res) =>
  res.json({ ok: true, product: "Quanto", mode: "experimental" }),
);
app.get("/api/ready", (_req, res) => {
  try {
    db.prepare("SELECT id FROM accounts LIMIT 1").get();
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});
app.post("/api/register", async (req, res) => {
  try {
    const b = req.body as RequestBody,
      c = (b.data as { card: Card })?.card;
    const ip = res.locals.ip as string,
      claimed = typeof b?.id === "string" && /^[a-f0-9]{64}$/.test(b.id) ? b.id : "";
    // Cheap rejections before any signature work: replays, locked pairs, verify budget.
    if (authLocked(ip, claimed))
      return res
        .status(429)
        .set("Retry-After", "60")
        .json({ error: "Too many failed attempts. Try again in a minute." });
    if (nonceSeen(claimed, b.nonce)) {
      failedAuth(ip, claimed);
      return res.status(409).json({ error: "Request already used." });
    }
    await validateCard(c);
    if (b.action !== "register" || !verifyRequest(c, b)) {
      failedAuth(ip, claimed);
      return res.status(401).json({ error: "Identity proof rejected." });
    }
    if (!acceptNonce(b.id, b.nonce))
      return res.status(409).json({ error: "Request already used." });
    if (!accountBudget(b.id, "register", res))
      return res.status(429).json({ error: "Identity request limit reached." });
    const count = (
      db.prepare("SELECT count(*) AS n FROM accounts").get() as { n: number }
    ).n;
    const old = db.prepare("SELECT card FROM accounts WHERE id=?").get(c.id) as
      { card: string } | undefined;
    if (old) {
      // A stale device must not overwrite a newer signed profile (name, handle, avatar).
      const prev = JSON.parse(old.card) as Card;
      if (
        (prev.updated || 0) > (c.updated || 0) ||
        (prev.updated &&
          prev.updated === c.updated &&
          canonical(prev) !== canonical(c))
      )
        return res.status(409).json({
          code: "stale-card",
          error:
            "A newer profile for this identity is already registered. Reload Quanto to continue.",
        });
    }
    if (!old) {
      const perIp = budget(
        "new-accounts-ip:" + res.locals.ip,
        LIMITS.newIdsPerIpHour,
        3600000,
      );
      const admission = budget("new-accounts", LIMITS.newIdsPerMinute);
      if (!admission.allowed || !perIp.allowed)
        return res
          .status(429)
          .set(
            "Retry-After",
            String(Math.max(admission.retry, perIp.allowed ? 1 : perIp.retry)),
          )
          .json({ error: "Registration is busy. Try again later." });
    }
    if (!old && Number.isFinite(LIMITS.maxIdentities) && count >= LIMITS.maxIdentities)
      return res
        .status(507)
        .json({ error: "Prototype identity capacity reached." });
    if (c.handle) {
      const taken = db
        .prepare("SELECT owner FROM handles WHERE handle=?")
        .get(c.handle) as { owner: string } | undefined;
      const previous = db
        .prepare("SELECT handle FROM handles WHERE owner=?")
        .get(c.id) as { handle: string } | undefined;
      if (taken && taken.owner !== c.id)
        return res.status(409).json({ error: "This handle is already taken." });
      if (previous && previous.handle !== c.handle)
        return res
          .status(409)
          .json({ error: "Your handle is permanent in this version." });
      db.prepare(
        "INSERT OR IGNORE INTO handles(handle,owner) VALUES (?,?)",
      ).run(c.handle, c.id);
    }
    db.prepare(
      "INSERT INTO accounts(id,card,seen) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET card=excluded.card, seen=excluded.seen",
    ).run(c.id, JSON.stringify(c), Date.now());
    res.json({ ok: true });
  } catch {
    res.status(400).json({ error: "Invalid registration." });
  }
});
app.get("/api/push-config", (_req, res) => res.json(push.config()));
// The service worker cannot sign requests; it proves only that it holds the secret
// push endpoint, and learns only whether the latest alert for it was a call.
app.post("/api/push-peek", (req, res) =>
  res.json(push.peek((req.body as { endpoint?: unknown })?.endpoint)),
);
loginRoutes(app, db, budget, clientIp);
app.post("/api/:action", async (req, res) => {
  try {
    const { body: b, chunk } = detachChunk(req.params.action, req.body);
    const id = typeof b?.id === "string" ? b.id : "";
    const row = db
      .prepare("SELECT card FROM accounts WHERE id=?")
      .get(id) as { card: string } | undefined;
    const ip = res.locals.ip as string;
    const denied = () =>
      res
        .status(401)
        .json({ error: "Authentication failed. Unlock your identity again." });
    if (!row) return denied();
    // Everything that costs no signature work happens first: a locked (address, identity)
    // pair, a replayed nonce (counted as a failure), and the per-address verify budget.
    if (authLocked(ip, id))
      return res
        .status(429)
        .set("Retry-After", "60")
        .json({ error: "Too many failed attempts. Try again in a minute." });
    if (nonceSeen(id, b.nonce)) {
      failedAuth(ip, id);
      return res.status(409).json({ error: "Request already used." });
    }
    // blob-put skipped the pre-parse charge; charge its signed part (without the chunk) here.
    const signed =
      ((req as any)[bodyBytes] || 0) -
      (typeof chunk === "string" ? chunk.length : 0);
    if (req.params.action === "blob-put" && !verifyAllowed(ip, Math.max(0, signed)))
      return res
        .status(429)
        .set("Retry-After", "60")
        .json({ error: "Relay is busy. Try again shortly." });
    if (b.action !== req.params.action || !verifyRequest(JSON.parse(row.card), b)) {
      failedAuth(ip, id);
      return denied();
    }
    if (!acceptNonce(b.id, b.nonce))
      return res.status(409).json({ error: "Request already used." });
    if (
      ![
        "allow",
        "sync",
        "send",
        "block",
        "contact",
        "people-search",
        ...loginActions,
        ...socialActions,
        ...receiptActions,
        ...channelActions,
        ...extrasActions,
        ...pushActions,
        ...blobActions,
        ...rpcActions,
      ].includes(b.action)
    )
      return res.status(404).json({ error: "Unknown action." });
    if (!accountBudget(b.id, b.action, res))
      return res.status(429).json({ error: "Identity request limit reached." });
    if (loginActions.includes(b.action))
      return accountAction(db, b, JSON.parse(row.card), res);
    if (pushActions.includes(b.action)) return push.action(b, res);
    if (rpcActions.includes(b.action)) return await chainRpc(b, res, budget, ip);
    if (blobActions.includes(b.action))
      return blobRoute(blobStore, db, b, chunk, res);
    if (channelActions.includes(b.action))
      return channels(db, b, JSON.parse(row.card), res, { trim, fairEvict });
    if (receiptActions.includes(b.action))
      return receipts(db, b, JSON.parse(row.card), res);
    if (extrasActions.includes(b.action))
      return extras(db, b, JSON.parse(row.card), res);
    if (socialActions.includes(b.action))
      return await social(db, b, JSON.parse(row.card), res, {
        trim,
        fairEvict,
        freshTime,
        notify: push.notify,
        budget,
        newChat: newChatAllowed,
      });
    if (b.action === "people-search") {
      const value = (b.data as { query?: unknown })?.query;
      if (typeof value !== "string" || value.length > 60)
        return res
          .status(400)
          .json({ error: "Use a name or username of 2–60 characters." });
      const query = value.trim().replace(/^@/, "").toLowerCase();
      if (query.length < 2) return res.json({ people: [] });
      // Escape SQL LIKE wildcards: an underscore in a handle is literal.
      const pattern = "%" + query.replace(/[!%_]/g, (ch) => "!" + ch) + "%";
      const rows = db
        .prepare(
          `SELECT a.card FROM handles h JOIN accounts a ON a.id=h.owner
        WHERE a.id<>? AND (h.handle LIKE ? ESCAPE '!' OR lower(json_extract(a.card,'$.name')) LIKE ? ESCAPE '!')
        AND NOT EXISTS (SELECT 1 FROM blocks WHERE (owner=? AND sender=a.id) OR (owner=a.id AND sender=?))
        ORDER BY CASE WHEN h.handle=? THEN 0 ELSE 1 END, h.handle LIMIT 20`,
        )
        .all(b.id, pattern, pattern, b.id, b.id, query) as { card: string }[];
      // Summaries only. Opening a result fetches the signed card by exact handle, so wallet
      // links are not bulk-enumerable through partial-name search.
      return res.json({
        people: rows.map((row) => {
          const c = JSON.parse(row.card) as Card;
          return {
            id: c.id,
            name: c.name,
            handle: c.handle,
            ...(c.avatar ? { avatar: c.avatar } : {}),
          };
        }),
      });
    }
    if (b.action === "contact") {
      let id = (b.data as { id?: string })?.id;
      if (typeof id === "string" && /^@[a-z][a-z0-9_]{3,23}$/.test(id)) {
        const foundHandle = db
          .prepare("SELECT owner FROM handles WHERE handle=?")
          .get(id.slice(1)) as { owner: string } | undefined;
        if (!foundHandle)
          return res
            .status(404)
            .json({ error: "No one has claimed that handle." });
        id = foundHandle.owner;
      }
      if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id))
        return res.status(400).json({ error: "Invalid contact link." });
      const found = db
        .prepare("SELECT card FROM accounts WHERE id=?")
        .get(id) as { card: string } | undefined;
      if (!found)
        return res.status(404).json({
          error:
            "Contact not found. Ask them to open Quanto and share their link again.",
        });
      return res.json({ card: JSON.parse(found.card) });
    }
    if (b.action === "block") {
      const data = b.data as { sender: string; blocked: boolean };
      if (
        !data ||
        typeof data.sender !== "string" ||
        !/^[a-f0-9]{64}$/.test(data.sender) ||
        data.sender === b.id ||
        typeof data.blocked !== "boolean"
      )
        return res.status(400).json({ error: "Invalid block request." });
      if (
        data.blocked &&
        !db
          .prepare("SELECT sender FROM blocks WHERE owner=? AND sender=?")
          .get(b.id, data.sender)
      ) {
        const count = db
          .prepare("SELECT count(*) AS n FROM blocks WHERE owner=?")
          .get(b.id) as { n: number };
        if (count.n >= 100)
          return res
            .status(507)
            .json({ error: "Blocked contact capacity reached." });
      }
      if (data.blocked) {
        db.prepare(
          "INSERT OR IGNORE INTO blocks(owner,sender) VALUES (?,?)",
        ).run(b.id, data.sender);
        // Pending call signals between the two go with the block.
        db.prepare(
          "DELETE FROM signals WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)",
        ).run(data.sender, b.id, b.id, data.sender);
      } else
        db.prepare("DELETE FROM blocks WHERE owner=? AND sender=?").run(
          b.id,
          data.sender,
        );
      return res.json({ ok: true });
    }
    if (b.action === "allow") {
      const senders = (b.data as { senders: string[] })?.senders;
      if (
        !Array.isArray(senders) ||
        senders.length > 100 ||
        senders.some(
          (id) => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id),
        )
      )
        return res.status(400).json({ error: "Invalid contact permissions." });
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM permissions WHERE owner=?").run(b.id);
        const add = db.prepare(
          "INSERT OR IGNORE INTO permissions(owner,sender) VALUES (?,?)",
        );
        for (const id of senders) add.run(b.id, id);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return res.json({ ok: true });
    }
    if (b.action === "sync") {
      const after = (b.data as { after: number })?.after;
      if (!Number.isSafeInteger(after) || after < 0)
        return res.status(400).json({ error: "Invalid cursor." });
      const query = () =>
        db
          .prepare(
            "SELECT seq,envelope FROM messages WHERE seq>? AND (sender=? OR recipient=?) ORDER BY seq LIMIT 50",
          )
          .all(after, b.id, b.id) as { seq: number; envelope: string }[];
      let rows = query();
      // Long-poll: with nothing new, hold the request until mail, typing or group
      // activity arrives for this account (or `wait` ms pass).
      const wait = waitMs((b.data as { wait?: unknown })?.wait);
      if (!rows.length && wait) {
        await waitFor("u:" + b.id, wait, res, b.id);
        if (res.writableEnded || res.destroyed) return;
        rows = query();
      }
      db.prepare("UPDATE accounts SET seen=? WHERE id=? AND seen<?").run(
        Date.now(),
        b.id,
        Date.now() - 30000,
      );
      return res.json({
        typing: typingFor("u:" + b.id, b.id),
        blocked: db
          .prepare("SELECT sender FROM blocks WHERE owner=?")
          .all(b.id)
          .map((row) => row.sender),
        messages: rows.map((r) => ({
          seq: r.seq,
          envelope: JSON.parse(r.envelope),
        })),
        // Newest group message per group from someone else (for unread markers).
        rooms: db
          .prepare(
            "SELECT room, MAX(seq) AS latest FROM room_messages WHERE recipient=? AND sender!=? GROUP BY room",
          )
          .all(b.id, b.id),
      });
    }
    if (b.action === "send") {
      const e = (b.data as { envelope: Envelope })?.envelope;
      const expires = (b.data as { expires?: number })?.expires;
      if (!verifyEnvelope(e, JSON.parse(row.card)) || e.from !== b.id)
        return res
          .status(400)
          .json({ error: "Message signature or format rejected." });
      if (!expiresOK(expires))
        return res.status(400).json({ error: "Invalid disappearing timer." });
      const r = deliverDm(
        e,
        expires,
        false,
        (b.data as { silent?: unknown })?.silent === true,
      );
      return r.status === 200
        ? res.json({ ok: true, id: e.id })
        : res.status(r.status).json({ error: r.error });
    }
    return res.status(404).json({ error: "Unknown action." });
  } catch {
    res.status(400).json({ error: "Invalid request." });
  }
});
app.use(express.static(resolve("dist"), { index: "index.html", maxAge: 0 }));
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const tooLarge = (err as { status?: number })?.status === 413;
    res.status(tooLarge ? 413 : 400).json({ error: "Request too large or malformed." });
  },
);
const port = Number(process.env.PORT || 47322);
// A request must arrive completely (headers and body) within these limits, so slow bodies
// cannot pin memory for Node's default 300 s. They do not limit response time: a long-poll
// that was fully received keeps waiting up to its 25 s.
const requestTimeout = LIMITS.requestTimeoutMs;
const server = createServer(
  {
    requestTimeout,
    headersTimeout: Math.min(LIMITS.headersTimeoutMs, requestTimeout),
    connectionsCheckingInterval: Math.max(
      250,
      Math.min(5000, Math.floor(requestTimeout / 4)),
    ),
  },
  app,
);
server.on("error", (err) => {
  console.error("Quanto failed to bind:", err.message);
  process.exitCode = 1;
  try {
    db.close();
  } catch {}
});
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  console.log(
    "Quanto listening on http://127.0.0.1:" +
      (typeof address === "object" && address ? address.port : port),
  );
});
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(cleaner);
  clearInterval(ticker);
  push.stop();
  const deadline = setTimeout(() => {
    server.closeAllConnections();
  }, 10000);
  deadline.unref();
  server.close(() => {
    clearTimeout(deadline);
    db.close();
    process.exit(0);
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
