import type { DatabaseSync } from "node:sqlite";
import type { Response } from "express";
import {
  verifyEnvelope,
  type Card,
  type Envelope,
  type RequestBody,
} from "../src/crypto.ts";
import { senderTotal, tableBytes, topSender } from "./totals.ts";

const envNum = (k: string, d: number) => {
  const n = Number(process.env[k]);
  return Number.isFinite(n) && n > 0 ? n : d;
};
/** Scheduled-message storage: bytes per sender, and for the whole relay (largest scheduler evicted). */
export const scheduledLimits = () => ({
  senderBytes: envNum("QUANTO_SCHEDULED_SENDER_BYTES", 25_000_000),
  totalBytes: envNum("QUANTO_SCHEDULED_TOTAL_BYTES", 512_000_000),
});

/**
 * Relay support for message features that need no plaintext:
 * unsend (delete for everyone), disappearing-message expiry, scheduled delivery,
 * typing indicators and last-seen presence. Contents stay end-to-end encrypted;
 * the relay only learns timing metadata it could already observe.
 */
export const extrasActions = [
  "unsend",
  "group-unsend",
  "clear-chat",
  "schedule",
  "group-schedule",
  "scheduled",
  "schedule-cancel",
  "typing",
  "presence",
  "presence-privacy",
  "dm-privacy",
];
const idOK = (x: unknown): x is string =>
  typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const lidOK = (x: unknown): x is string =>
  typeof x === "string" && /^[a-f0-9-]{36}$/.test(x);
const DAY = 86400000;
export const MAX_TTL = 32 * DAY;
export const MAX_SCHEDULE = 366 * DAY;
export function extrasSchema(db: DatabaseSync) {
  for (const sql of [
    "ALTER TABLE messages ADD COLUMN expires INTEGER",
    "ALTER TABLE room_messages ADD COLUMN expires INTEGER",
    "ALTER TABLE accounts ADD COLUMN hide_seen INTEGER",
    "ALTER TABLE accounts ADD COLUMN dm_closed INTEGER",
    "CREATE INDEX IF NOT EXISTS room_messages_recipient ON room_messages(recipient, seq)",
  ])
    try {
      db.exec(sql);
    } catch {}
  db.exec(`CREATE TABLE IF NOT EXISTS scheduled(id TEXT PRIMARY KEY, sender TEXT NOT NULL, kind TEXT NOT NULL, room TEXT, at INTEGER NOT NULL, payload TEXT NOT NULL, size INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS scheduled_at ON scheduled(at);
 CREATE INDEX IF NOT EXISTS scheduled_sender ON scheduled(sender);
 CREATE INDEX IF NOT EXISTS messages_expires ON messages(expires) WHERE expires IS NOT NULL;
 CREATE INDEX IF NOT EXISTS room_messages_expires ON room_messages(expires) WHERE expires IS NOT NULL;`);
}
/** Optional expiry for a message sent now (disappearing messages). */
export const expiresOK = (x: unknown, from = Date.now()) =>
  x === undefined ||
  x === null ||
  (Number.isSafeInteger(x) &&
    (x as number) > from &&
    (x as number) <= from + MAX_TTL);

const typing = new Map<string, Map<string, number>>();
let typingEntries = 0;
/** Who is typing to `key` ("u:<id>" for a direct chat, "r:<room>" for a group), excluding `me`. */
export function typingFor(key: string, me: string): string[] {
  const m = typing.get(key);
  if (!m) return [];
  const now = Date.now(),
    out: string[] = [];
  for (const [from, until] of m) {
    if (until < now) {
      m.delete(from);
      typingEntries--;
    } else if (from !== me) out.push(from);
  }
  if (!m.size) typing.delete(key);
  return out;
}
function setTyping(key: string, from: string) {
  if (typingEntries > 50000) {
    typing.clear();
    typingEntries = 0;
  }
  let m = typing.get(key);
  if (!m) typing.set(key, (m = new Map()));
  if (!m.has(from)) typingEntries++;
  m.set(from, Date.now() + 6000);
  wake(key);
}

export type Delivery = { status: number; error?: string };
export type Deliver = {
  /** Stores a direct message, re-checking recipient, permission and blocks. */
  dm: (e: Envelope, expires?: number, scheduled?: boolean) => Delivery;
  /** Stores a group batch, re-checking membership and blocks. */
  group: (sender: string, card: Card, d: any, scheduled?: boolean) => Delivery;
};

/**
 * Who may message `owner`: anyone, unless the owner chose "only my contacts"
 * (then only senders on the owner's contact list). Blocks are checked separately.
 */
/**
 * Long-poll support. A sync request with `wait` parks here (at most 25 s) until something
 * for its key arrives: "u:<id>" direct mail, "r:<room>" group mail, "s:<id>" call signals.
 */
const waiters = new Map<string, Set<() => void>>();
let parked = 0;
export const waitMs = (x: unknown) =>
  Number.isSafeInteger(x) && (x as number) > 0 ? Math.min(x as number, 25000) : 0;
export function wake(key: string) {
  const set = waiters.get(key);
  if (!set) return;
  waiters.delete(key);
  for (const done of [...set]) done();
}
/**
 * Slots are counted per (key, identity) and per identity, so one member of a group cannot use
 * up the group's slots and make everyone else's long-polls return at once.
 */
export const WAIT_LIMITS = { perKeyIdentity: 4, perIdentity: 24, perKey: 256, total: 20000 };
const keySlots = new Map<string, number>();
const identitySlots = new Map<string, number>();
const bump = (m: Map<string, number>, k: string, by: number) => {
  const n = (m.get(k) || 0) + by;
  if (n > 0) m.set(k, n);
  else m.delete(k);
};
export function waitFor(
  key: string,
  ms: number,
  res?: { on(event: "close", f: () => void): unknown },
  who = "",
): Promise<void> {
  return new Promise((resolve) => {
    const slot = key + "|" + who;
    if (
      ms <= 0 ||
      parked >= WAIT_LIMITS.total ||
      (waiters.get(key)?.size || 0) >= WAIT_LIMITS.perKey ||
      (keySlots.get(slot) || 0) >= WAIT_LIMITS.perKeyIdentity ||
      (!!who && (identitySlots.get(who) || 0) >= WAIT_LIMITS.perIdentity)
    )
      return resolve();
    let set = waiters.get(key);
    if (!set) waiters.set(key, (set = new Set()));
    parked++;
    bump(keySlots, slot, 1);
    if (who) bump(identitySlots, who, 1);
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      parked--;
      bump(keySlots, slot, -1);
      if (who) bump(identitySlots, who, -1);
      clearTimeout(timer);
      set!.delete(done);
      if (!set!.size && waiters.get(key) === set) waiters.delete(key);
      resolve();
    };
    const timer = setTimeout(done, ms);
    set.add(done);
    res?.on("close", done);
  });
}
export function canMessage(db: DatabaseSync, owner: string, sender: string) {
  if (
    db
      .prepare("SELECT owner FROM permissions WHERE owner=? AND sender=?")
      .get(owner, sender)
  )
    return true;
  const row = db
    .prepare("SELECT dm_closed FROM accounts WHERE id=?")
    .get(owner) as { dm_closed: number | null } | undefined;
  return !!row && row.dm_closed !== 1;
}
export function extras(
  db: DatabaseSync,
  b: RequestBody,
  card: Card,
  res: Response,
) {
  const d = (b.data || {}) as any;
  const now = Date.now();
  const fail = (status: number, error: string) =>
    res.status(status).json({ error });
  const allowed = (owner: string, sender: string) =>
    !!db
      .prepare("SELECT owner FROM permissions WHERE owner=? AND sender=?")
      .get(owner, sender);
  const blocked = (a: string, c: string) =>
    !!db
      .prepare(
        "SELECT owner FROM blocks WHERE (owner=? AND sender=?) OR (owner=? AND sender=?)",
      )
      .get(a, c, c, a);
  const active = (room: string, id: string) =>
    (
      db
        .prepare("SELECT state FROM room_members WHERE room=? AND identity=?")
        .get(room, id) as { state: string } | undefined
    )?.state === "active";
  const pending = () =>
    (
      db
        .prepare("SELECT count(*) AS n FROM scheduled WHERE sender=?")
        .get(b.id) as { n: number }
    ).n;
  /**
   * Stores a scheduled item within the sender's byte quota. If the relay-wide budget is then
   * exceeded, whoever schedules the most loses their furthest-out items first.
   */
  const storeScheduled = (
    id: string,
    kind: "dm" | "group",
    room: string | null,
    at: number,
    payload: string,
  ) => {
    const lim = scheduledLimits();
    if (senderTotal(db, "scheduled", b.id) + payload.length > lim.senderBytes)
      return fail(
        413,
        "Your scheduled messages use too much space. Send or cancel some first.",
      );
    let kept = false;
    db.exec("BEGIN");
    try {
      db.prepare(
        "INSERT INTO scheduled(id,sender,kind,room,at,payload,size) VALUES(?,?,?,?,?,?,?)",
      ).run(id, b.id, kind, room, at, payload, payload.length);
      for (
        let guard = 0;
        guard < 10000 && tableBytes(db, "scheduled") > lim.totalBytes;
        guard++
      ) {
        const top = topSender(db, "scheduled");
        if (!top) break;
        db.prepare(
          "DELETE FROM scheduled WHERE id=(SELECT id FROM scheduled WHERE sender=? ORDER BY at DESC LIMIT 1)",
        ).run(top);
      }
      kept = !!db.prepare("SELECT 1 FROM scheduled WHERE id=?").get(id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return kept
      ? res.json({ ok: true })
      : fail(507, "Scheduled storage is full. Try again later.");
  };
  switch (b.action) {
    case "unsend": {
      if (!lidOK(d.id)) return fail(400, "Invalid message.");
      const r = db
        .prepare("DELETE FROM messages WHERE id=? AND sender=?")
        .run(d.id, b.id);
      db.prepare("DELETE FROM scheduled WHERE id=? AND sender=?").run(
        d.id,
        b.id,
      );
      return res.json({ ok: true, removed: Number(r.changes) });
    }
    case "clear-chat": {
      // Delete chat for both: every stored message between the two people,
      // plus the caller's own scheduled messages to that person.
      if (!idOK(d.peer)) return fail(400, "Invalid contact.");
      const r = db
        .prepare(
          "DELETE FROM messages WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)",
        )
        .run(b.id, d.peer, d.peer, b.id);
      db.prepare(
        "DELETE FROM scheduled WHERE sender=? AND kind='dm' AND json_extract(payload,'$.envelope.to')=?",
      ).run(b.id, d.peer);
      return res.json({ ok: true, removed: Number(r.changes) });
    }
    case "group-unsend": {
      if (!lidOK(d.room) || !lidOK(d.batch))
        return fail(400, "Invalid message.");
      const r = db
        .prepare(
          "DELETE FROM room_messages WHERE room=? AND batch=? AND sender=?",
        )
        .run(d.room, d.batch, b.id);
      db.prepare(
        "DELETE FROM room_batches WHERE room=? AND batch=? AND sender=?",
      ).run(d.room, d.batch, b.id);
      db.prepare("DELETE FROM scheduled WHERE id=? AND sender=?").run(
        d.batch,
        b.id,
      );
      return res.json({ ok: true, removed: Number(r.changes) });
    }
    case "schedule": {
      const e = d.envelope as Envelope;
      const at = d.at;
      if (
        !Number.isSafeInteger(at) ||
        at < now + 15000 ||
        at > now + MAX_SCHEDULE ||
        !verifyEnvelope(e, card) ||
        e.from !== b.id ||
        e.time !== at ||
        !expiresOK(d.expires, at)
      )
        return fail(
          400,
          "Choose a time at least a minute from now and within a year.",
        );
      if (!db.prepare("SELECT id FROM accounts WHERE id=?").get(e.to))
        return fail(
          404,
          "Your contact has not registered with this relay yet.",
        );
      if (e.to !== b.id && (!canMessage(db, e.to, b.id) || blocked(e.to, b.id)))
        return fail(
          403,
          "This person only accepts messages from their contacts. Ask them to add you.",
        );
      const payload = JSON.stringify({
        envelope: e,
        expires: d.expires ?? undefined,
      });
      const old = db
        .prepare("SELECT payload FROM scheduled WHERE id=?")
        .get(e.id) as { payload: string } | undefined;
      if (old)
        return old.payload === payload
          ? res.json({ ok: true })
          : fail(409, "Message ID conflict.");
      if (payload.length > 700000)
        return fail(413, "Scheduled message too large.");
      if (pending() >= 100)
        return fail(429, "You have 100 scheduled messages already.");
      return storeScheduled(e.id, "dm", null, at, payload);
    }
    case "group-schedule": {
      const at = d.at,
        es = d.envelopes as Envelope[];
      if (
        !lidOK(d.room) ||
        !lidOK(d.batch) ||
        !Number.isSafeInteger(at) ||
        at < now + 15000 ||
        at > now + MAX_SCHEDULE ||
        !Array.isArray(es) ||
        !es.length ||
        es.length > 64 ||
        es.some(
          (e) => !verifyEnvelope(e, card) || e.from !== b.id || e.time !== at,
        ) ||
        !expiresOK(d.expires, at)
      )
        return fail(
          400,
          "Choose a time at least a minute from now and within a year.",
        );
      if (!active(d.room, b.id))
        return fail(403, "Rejoin this group before sending.");
      const payload = JSON.stringify({
        room: d.room,
        batch: d.batch,
        envelopes: es,
        commit: d.commit,
        commitProof: d.commitProof,
        expires: d.expires ?? undefined,
      });
      if (db.prepare("SELECT id FROM scheduled WHERE id=?").get(d.batch))
        return res.json({ ok: true });
      if (payload.length > 2400000)
        return fail(413, "Scheduled message too large.");
      if (pending() >= 100)
        return fail(429, "You have 100 scheduled messages already.");
      return storeScheduled(d.batch, "group", d.room, at, payload);
    }
    case "scheduled": {
      const rows = db
        .prepare(
          "SELECT id,kind,room,at,payload FROM scheduled WHERE sender=? ORDER BY at LIMIT 100",
        )
        .all(b.id) as {
        id: string;
        kind: string;
        room: string | null;
        at: number;
        payload: string;
      }[];
      return res.json({
        items: rows.map((r) => {
          const p = JSON.parse(r.payload);
          // The sender decrypts its own copy: the sender box of a DM, or its own group envelope.
          const envelope =
            r.kind === "dm"
              ? p.envelope
              : (p.envelopes as Envelope[]).find((e) => e.to === b.id) ||
                p.envelopes[0];
          return {
            id: r.id,
            kind: r.kind,
            room: r.room,
            at: r.at,
            to: r.kind === "dm" ? p.envelope.to : null,
            envelope,
          };
        }),
      });
    }
    case "schedule-cancel": {
      if (!lidOK(d.id)) return fail(400, "Invalid message.");
      db.prepare("DELETE FROM scheduled WHERE id=? AND sender=?").run(
        d.id,
        b.id,
      );
      return res.json({ ok: true });
    }
    case "typing": {
      if (idOK(d.to)) {
        // Typing is shown only to people who accepted the sender: on their contact list, or
        // who already wrote to them. A stranger's typing never reaches (or wakes) anyone.
        if (
          d.to === b.id ||
          !canMessage(db, d.to, b.id) ||
          blocked(d.to, b.id) ||
          !(
            allowed(d.to, b.id) ||
            db
              .prepare("SELECT 1 FROM messages WHERE sender=? AND recipient=? LIMIT 1")
              .get(d.to, b.id)
          )
        )
          return res.json({ ok: true });
        setTyping("u:" + d.to, b.id);
      } else if (lidOK(d.room)) {
        if (!active(d.room, b.id)) return res.json({ ok: true });
        setTyping("r:" + d.room, b.id);
      } else return fail(400, "Invalid typing target.");
      return res.json({ ok: true });
    }
    case "presence": {
      const ids = d.ids;
      if (!Array.isArray(ids) || ids.length > 200 || ids.some((x) => !idOK(x)))
        return fail(400, "Invalid presence request.");
      const mine = db
        .prepare("SELECT hide_seen FROM accounts WHERE id=?")
        .get(b.id) as { hide_seen: number | null } | undefined;
      const hideMine = !!mine?.hide_seen;
      const out: Record<string, { seen: number | null; online: boolean }> = {};
      for (const id of ids) {
        // Only people who added you share their presence with you; hiding yours hides theirs too.
        if (id === b.id || !allowed(id, b.id) || blocked(id, b.id)) continue;
        const r = db
          .prepare("SELECT seen,hide_seen FROM accounts WHERE id=?")
          .get(id) as
          { seen: number | null; hide_seen: number | null } | undefined;
        if (!r) continue;
        const online = !!r.seen && now - r.seen < 70000;
        out[id] =
          hideMine || r.hide_seen
            ? { seen: null, online: false }
            : {
                seen: r.seen ? Math.floor(r.seen / 60000) * 60000 : null,
                online,
              };
      }
      return res.json({ presence: out, hidden: hideMine });
    }
    case "presence-privacy": {
      if (typeof d.hide !== "boolean") return fail(400, "Invalid setting.");
      db.prepare("UPDATE accounts SET hide_seen=? WHERE id=?").run(
        d.hide ? 1 : 0,
        b.id,
      );
      return res.json({ ok: true, hidden: d.hide });
    }
    case "dm-privacy": {
      if (d.closed !== undefined) {
        if (typeof d.closed !== "boolean") return fail(400, "Invalid setting.");
        db.prepare("UPDATE accounts SET dm_closed=? WHERE id=?").run(
          d.closed ? 1 : 0,
          b.id,
        );
      }
      const row = db
        .prepare("SELECT dm_closed FROM accounts WHERE id=?")
        .get(b.id) as { dm_closed: number | null } | undefined;
      return res.json({ ok: true, closed: row?.dm_closed === 1 });
    }
  }
  return fail(404, "Unknown action.");
}

/** Deletes expired messages and delivers due scheduled ones. Safe to call often. */
export function extrasTick(db: DatabaseSync, deliver: Deliver) {
  const now = Date.now();
  db.prepare(
    "DELETE FROM messages WHERE expires IS NOT NULL AND expires<=?",
  ).run(now);
  db.prepare(
    "DELETE FROM room_messages WHERE expires IS NOT NULL AND expires<=?",
  ).run(now);
  const due = db
    .prepare(
      "SELECT id,sender,kind,payload FROM scheduled WHERE at<=? ORDER BY at LIMIT 200",
    )
    .all(now) as {
    id: string;
    sender: string;
    kind: string;
    payload: string;
  }[];
  for (const r of due) {
    db.prepare("DELETE FROM scheduled WHERE id=?").run(r.id);
    try {
      const p = JSON.parse(r.payload);
      if (r.kind === "dm") deliver.dm(p.envelope, p.expires, true);
      else {
        const row = db
          .prepare("SELECT card FROM accounts WHERE id=?")
          .get(r.sender) as { card: string } | undefined;
        if (row) deliver.group(r.sender, JSON.parse(row.card), p, true);
      }
    } catch {
      // A scheduled item that can no longer be delivered (block, left group) is dropped.
    }
  }
}
