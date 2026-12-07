import type { DatabaseSync } from "node:sqlite";
import type { Response } from "express";
import { rtcConfig } from "./turn.ts";
import {
  canonical,
  verify,
  verifyEnvelope,
  type Card,
  type Envelope,
  type RequestBody,
} from "../src/crypto.ts";
import {
  groupBody,
  memberStateBody,
  batchBody,
  rosterBody,
  adminsBody,
  groupDeleteBody,
  GROUP_MAX,
} from "../src/social.ts";
import { typingFor, expiresOK, canMessage, wake, waitFor, waitMs } from "./extras.ts";
export type Storage = {
  trim: (
    table: string,
    where: string,
    params: (string | number)[],
    maxRows: number,
    maxBytes: number,
  ) => void;
  fairEvict: (table: string, maxBytes: number) => void;
  freshTime?: (t: unknown) => boolean;
  /** Contentless push wake-up (server/push.ts); fire-and-forget. */
  notify?: (
    recipients: string[],
    chat: string,
    kind: "message" | "call",
  ) => void;
  /** Persistent rate budget (index.ts). */
  budget?: (
    bucket: string,
    limit: number,
    window?: number,
  ) => { allowed: boolean; retry: number };
  /** Spends a daily new-chat slot when `from` has no contact or conversation with `to`. */
  newChat?: (from: string, to: string) => boolean;
};
const DAY = 86400000;
const envNum = (k: string, d: number) => {
  const n = Number(process.env[k]);
  return Number.isFinite(n) && n > 0 ? n : d;
};
/** Groups one identity may be active in. Invitations do not count (they are capped and expire). */
export const GROUPS_PER_MEMBER = 30;
const GROUPS_CREATED_PER_DAY = () => envNum("QUANTO_GROUPS_PER_DAY", 50);
const INVITE_TTL = () => envNum("QUANTO_INVITE_TTL_DAYS", 30) * DAY;
const SIGNALS_PER_PAIR = () => envNum("QUANTO_SIGNALS_PER_PAIR", 20);
const SIGNALS_PER_SENDER = () => envNum("QUANTO_SIGNALS_PER_SENDER", 100);
const activeGroups = (db: DatabaseSync, id: string) =>
  (
    db
      .prepare(
        "SELECT count(*) AS n FROM room_members WHERE identity=? AND state='active'",
      )
      .get(id) as { n: number }
  ).n;
/** Removes a group and everything stored for it. Call inside a transaction. */
function dropRoom(db: DatabaseSync, room: string) {
  const everyone = (
    db.prepare("SELECT identity FROM room_members WHERE room=?").all(room) as {
      identity: string;
    }[]
  ).map((x) => x.identity);
  for (const t of ["room_messages", "room_batches", "room_members", "room_rosters"])
    db.prepare(`DELETE FROM ${t} WHERE room=?`).run(room);
  try {
    db.prepare("DELETE FROM scheduled WHERE room=?").run(room);
  } catch {}
  db.prepare("DELETE FROM rooms WHERE id=?").run(room);
  return everyone;
}
function inTx<T>(db: DatabaseSync, f: () => T): T {
  db.exec("BEGIN");
  try {
    const out = f();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
const wakeAll = (room: string, ids: string[]) => {
  wake("r:" + room);
  for (const id of ids) wake("u:" + id);
};
/** Deletes the group if no member is active any more (everyone left, or only invitations remain). */
export function dropIfEmpty(db: DatabaseSync, room: string) {
  if (
    db
      .prepare("SELECT 1 FROM room_members WHERE room=? AND state='active' LIMIT 1")
      .get(room)
  )
    return false;
  wakeAll(room, inTx(db, () => dropRoom(db, room)));
  return true;
}
/** Periodic cleanup: expired invitations, then groups with no active member. */
export function socialSweep(db: DatabaseSync, now = Date.now()) {
  db.prepare(
    "DELETE FROM room_members WHERE state='invited' AND coalesce(since,0)<?",
  ).run(now - INVITE_TTL());
  const empty = db
    .prepare(
      "SELECT id FROM rooms r WHERE NOT EXISTS (SELECT 1 FROM room_members m WHERE m.room=r.id AND m.state='active') LIMIT 500",
    )
    .all() as { id: string }[];
  for (const r of empty) dropIfEmpty(db, r.id);
  return empty.length;
}
const idOK = (x: unknown): x is string =>
  typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const roomOK = (x: unknown): x is string =>
  typeof x === "string" && /^[a-f0-9-]{36}$/.test(x);
type Member = { id: string; state: string };
type RoomRow = {
  id: string;
  name: string;
  owner: string;
  created: number;
  proof: string;
  about: string | null;
  version: number | null;
  signer: string | null;
  admins: string | null;
  admins_proof: string | null;
};
const adminList = (x: string | null) => {
  try {
    const v = JSON.parse(x || "[]");
    return Array.isArray(v) ? (v.filter(idOK) as string[]) : [];
  } catch {
    return [];
  }
};
/** The signed roster as members verify it (rosterValid in src/social.ts). */
const snapshot = (r: RoomRow, members: string[]) => ({
  id: r.id,
  name: r.name,
  about: r.about || "",
  owner: r.owner,
  admins: adminList(r.admins),
  adminsProof: r.admins_proof ?? null,
  version: r.version || 0,
  signer: r.signer ?? null,
  proof: r.proof,
  members: [...members].sort(),
});
export function socialSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,name TEXT NOT NULL,owner TEXT NOT NULL,created INTEGER NOT NULL,proof TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS room_members(room TEXT NOT NULL,identity TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(room,identity));
 CREATE INDEX IF NOT EXISTS room_identity ON room_members(identity);
 CREATE TABLE IF NOT EXISTS room_messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT NOT NULL,batch TEXT NOT NULL,sender TEXT NOT NULL,recipient TEXT NOT NULL,envelope TEXT NOT NULL,UNIQUE(room,batch,recipient));
 CREATE INDEX IF NOT EXISTS room_inbox ON room_messages(room,recipient,seq);
 CREATE TABLE IF NOT EXISTS signals(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,sender TEXT NOT NULL,recipient TEXT NOT NULL,envelope TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS signal_inbox ON signals(recipient,seq);
 CREATE TABLE IF NOT EXISTS room_batches(room TEXT NOT NULL,batch TEXT NOT NULL,sender TEXT NOT NULL,commit_hash TEXT NOT NULL,proof TEXT NOT NULL,PRIMARY KEY(room,batch));`);
  // Signed roster history, so members can still verify messages sent under an older roster.
  db.exec(
    "CREATE TABLE IF NOT EXISTS room_rosters(room TEXT NOT NULL,version INTEGER NOT NULL,roster TEXT NOT NULL,PRIMARY KEY(room,version))",
  );
  for (const sql of [
    "ALTER TABLE room_members ADD COLUMN proof TEXT",
    "ALTER TABLE room_messages ADD COLUMN size INTEGER",
    "ALTER TABLE rooms ADD COLUMN about TEXT",
    "ALTER TABLE rooms ADD COLUMN version INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE rooms ADD COLUMN signer TEXT",
    "ALTER TABLE rooms ADD COLUMN admins TEXT",
    "ALTER TABLE rooms ADD COLUMN admins_proof TEXT",
    "ALTER TABLE room_members ADD COLUMN since INTEGER",
  ])
    try {
      db.exec(sql);
    } catch {}
  db.exec("UPDATE room_messages SET size=length(envelope) WHERE size IS NULL");
  // Invitations from before `since` existed start their expiry clock now.
  db.prepare("UPDATE room_members SET since=? WHERE since IS NULL").run(Date.now());
  db.exec("CREATE INDEX IF NOT EXISTS signals_pair ON signals(sender, recipient)");
}
export const socialActions = [
  "groups",
  "group-create",
  "group-join",
  "group-leave",
  "group-sync",
  "group-send",
  "group-update",
  "group-delete",
  "group-history",
  "group-last",
  "signal",
  "signals",
  "rtc-config",
];
export async function social(
  db: DatabaseSync,
  b: RequestBody,
  card: Card,
  res: Response,
  store: Storage,
) {
  const d = b.data as any;
  const fresh = store.freshTime || (() => true);
  const blocked = (a: string, c: string) =>
    !!db
      .prepare(
        "SELECT owner FROM blocks WHERE (owner=? AND sender=?) OR (owner=? AND sender=?)",
      )
      .get(a, c, c, a);
  const allowed = (a: string, c: string) =>
    !!db
      .prepare("SELECT owner FROM permissions WHERE owner=? AND sender=?")
      .get(a, c);
  const members = (room: string) =>
    db
      .prepare(
        "SELECT identity AS id,state,proof FROM room_members WHERE room=? ORDER BY identity",
      )
      .all(room) as Member[];
  const member = (room: string) =>
    db
      .prepare("SELECT state FROM room_members WHERE room=? AND identity=?")
      .get(room, b.id) as { state: string } | undefined;
  const fail = (status: number, error: string) =>
    res.status(status).json({ error });
  if (b.action === "rtc-config") {
    // TURN credentials only for a call with someone who accepts this caller and no block.
    if (
      !idOK(d?.peer) ||
      d.peer === b.id ||
      !canMessage(db, d.peer, b.id) ||
      blocked(b.id, d.peer)
    )
      return fail(403, "This person only accepts calls from their contacts.");
    try {
      return res.json(await rtcConfig(b.id));
    } catch (e) {
      return fail(503, (e as Error).message);
    }
  }
  if (b.action === "signals") {
    if (!Number.isSafeInteger(d?.after) || d.after < 0)
      return fail(400, "Invalid cursor.");
    const query = () =>
      db
        .prepare(
          "SELECT seq,envelope FROM signals WHERE recipient=? AND seq>? AND expires>? ORDER BY seq LIMIT 50",
        )
        .all(b.id, d.after, Date.now()) as { seq: number; envelope: string }[];
    let rows = query();
    const wait = waitMs(d.wait);
    if (!rows.length && wait) {
      await waitFor("s:" + b.id, wait, res, b.id);
      if (res.writableEnded || res.destroyed) return;
      rows = query();
    }
    return res.json({
      messages: rows.map((x) => ({
        seq: x.seq,
        envelope: JSON.parse(x.envelope),
      })),
    });
  }
  if (b.action === "signal") {
    const e = d?.envelope as Envelope;
    if (
      !verifyEnvelope(e, card) ||
      e.from !== b.id ||
      e.to === b.id ||
      !fresh(e.time) ||
      JSON.stringify(e).length > 65000
    )
      return fail(400, "Invalid call signal.");
    if (!canMessage(db, e.to, b.id) || blocked(b.id, e.to))
      return fail(403, "This person only accepts calls from their contacts.");
    const old = db
      .prepare("SELECT envelope FROM signals WHERE id=?")
      .get(e.id) as { envelope: string } | undefined;
    if (old)
      return canonical(JSON.parse(old.envelope)) === canonical(e)
        ? res.json({ ok: true })
        : fail(409, "Signal ID conflict.");
    db.prepare("DELETE FROM signals WHERE expires<=?").run(Date.now());
    // Pending signals are capped per (sender, recipient) and per sender, never per recipient:
    // strangers filling someone's queue must not stop their contacts from calling them.
    const pair = db
      .prepare("SELECT count(*) AS n FROM signals WHERE sender=? AND recipient=?")
      .get(b.id, e.to) as { n: number };
    const mine = db
      .prepare("SELECT count(*) AS n FROM signals WHERE sender=?")
      .get(b.id) as { n: number };
    if (pair.n >= SIGNALS_PER_PAIR() || mine.n >= SIGNALS_PER_SENDER())
      return fail(429, "Too many pending call signals.");
    db.prepare(
      "INSERT INTO signals(id,sender,recipient,envelope,expires) VALUES(?,?,?,?,?)",
    ).run(e.id, b.id, e.to, JSON.stringify(e), Date.now() + 120000);
    // Only a client-flagged call offer wakes the callee; answers/ICE/hang-ups never do.
    if (d.ring === true) store.notify?.([e.to], b.id, "call");
    wake("s:" + e.to);
    return res.json({ ok: true });
  }
  if (b.action === "groups") {
    const rooms = db
      .prepare(
        "SELECT r.* FROM rooms r JOIN room_members m ON r.id=m.room WHERE m.identity=? AND m.state!=? ORDER BY r.created DESC",
      )
      .all(b.id, "left");
    const last = db.prepare(
      "SELECT seq,json_extract(envelope,'$.time') AS time FROM room_messages WHERE room=? AND recipient=? ORDER BY seq DESC LIMIT 1",
    );
    return res.json({
      rooms: (rooms as RoomRow[]).map(({ admins, admins_proof, ...r }) => ({
        ...r,
        about: r.about || "",
        version: r.version || 0,
        admins: adminList(admins),
        adminsProof: admins_proof ?? null,
        members: members(String(r.id)),
        last: (last.get(r.id, b.id) as { seq: number; time: number | null }) || null,
      })),
    });
  }
  if (b.action === "group-create") {
    if (
      !roomOK(d?.id) ||
      typeof d?.name !== "string" ||
      !d.name.trim() ||
      d.name.length > 60 ||
      !Array.isArray(d.members) ||
      d.members.length < 2 ||
      d.members.length > GROUP_MAX ||
      d.members.some((x: unknown) => !idOK(x)) ||
      new Set(d.members).size !== d.members.length ||
      !d.members.includes(b.id)
    )
      return fail(
        400,
        `Groups need a name and 2–${GROUP_MAX} distinct members including you.`,
      );
    if (
      !verify(
        card,
        groupBody({ id: d.id, name: d.name.trim(), owner: b.id }, d.members),
        d.proof,
      )
    )
      return fail(400, "Group signature rejected.");
    const old = db
      .prepare("SELECT owner,name FROM rooms WHERE id=?")
      .get(d.id) as { owner: string; name: string } | undefined;
    if (old)
      return old.owner === b.id &&
        old.name === d.name.trim() &&
        canonical(members(d.id).map((x) => x.id)) ===
          canonical([...d.members].sort())
        ? res.json({ ok: true, id: d.id })
        : fail(409, "Group ID conflict.");
    // Only the creator joins now; invitees are counted when they accept (group-join).
    if (activeGroups(db, b.id) >= GROUPS_PER_MEMBER)
      return fail(507, `You are already in ${GROUPS_PER_MEMBER} groups. Leave one first.`);
    for (const id of d.members) {
      if (!db.prepare("SELECT id FROM accounts WHERE id=?").get(id))
        return fail(404, "Every member must register first.");
      if (id !== b.id && (!canMessage(db, id, b.id) || blocked(id, b.id)))
        return fail(
          403,
          "Someone you picked only accepts messages from their contacts. Ask them to add you.",
        );
    }
    // Per-identity quota instead of a global group count.
    if (
      store.budget &&
      !store.budget("groups-created:" + b.id, GROUPS_CREATED_PER_DAY(), DAY).allowed
    )
      return fail(429, "You have created too many groups today. Try again tomorrow.");
    // Inviting a stranger spends a new-chat slot, like messaging one.
    if (store.newChat && d.members.some((id: string) => !store.newChat!(b.id, id)))
      return fail(429, "You have started too many new chats today. Try again tomorrow.");
    db.exec("BEGIN");
    try {
      db.prepare("INSERT INTO rooms(id,name,owner,created,proof) VALUES(?,?,?,?,?)").run(
        d.id,
        d.name.trim(),
        b.id,
        Date.now(),
        d.proof,
      );
      for (const id of d.members)
        db.prepare(
          "INSERT INTO room_members(room,identity,state,since) VALUES(?,?,?,?)",
        ).run(d.id, id, id === b.id ? "active" : "invited", Date.now());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return res.json({ ok: true, id: d.id });
  }
  if (!roomOK(d?.room)) return fail(400, "Invalid group.");
  const me = member(d.room);
  if (!me || me.state === "left")
    return fail(403, "You are not a member of this group.");
  // Joins and leaves carry the member's own signature, so other members can verify them
  // instead of trusting the relay's membership list.
  if (b.action === "group-join") {
    if (!verify(card, memberStateBody(d.room, b.id, "active"), d.proof))
      return fail(400, "Join signature rejected.");
    if (me.state !== "active" && activeGroups(db, b.id) >= GROUPS_PER_MEMBER)
      return fail(507, `You are already in ${GROUPS_PER_MEMBER} groups. Leave one first.`);
    db.prepare(
      "UPDATE room_members SET state='active',proof=? WHERE room=? AND identity=? AND state IN ('invited','active')",
    ).run(d.proof, d.room, b.id);
    return res.json({ ok: true });
  }
  if (b.action === "group-leave") {
    if (!verify(card, memberStateBody(d.room, b.id, "left"), d.proof))
      return fail(400, "Leave signature rejected.");
    db.prepare(
      "UPDATE room_members SET state='left',proof=? WHERE room=? AND identity=?",
    ).run(d.proof, d.room, b.id);
    // The last active member leaving deletes the group (nobody could use or delete it).
    const deleted = dropIfEmpty(db, d.room);
    return res.json({ ok: true, ...(deleted ? { deleted: true } : {}) });
  }
  if (me.state !== "active") return fail(403, "Accept this invitation first.");
  if (b.action === "group-update") return groupUpdate();
  if (b.action === "group-delete") {
    const room = db.prepare("SELECT owner FROM rooms WHERE id=?").get(d.room) as
      | { owner: string }
      | undefined;
    if (!room || room.owner !== b.id)
      return fail(403, "Only the owner can delete this group.");
    if (!verify(card, groupDeleteBody(d.room), d.proof))
      return fail(400, "Delete signature rejected.");
    wakeAll(d.room, inTx(db, () => dropRoom(db, d.room)));
    return res.json({ ok: true });
  }
  if (b.action === "group-history") {
    const rows = db
      .prepare(
        "SELECT roster FROM room_rosters WHERE room=? ORDER BY version DESC LIMIT 200",
      )
      .all(d.room) as { roster: string }[];
    const room = db.prepare("SELECT * FROM rooms WHERE id=?").get(d.room) as RoomRow;
    return res.json({
      rosters: [
        snapshot(room, members(d.room).map((x) => x.id)),
        ...rows.map((x) => JSON.parse(x.roster)),
      ],
    });
  }
  if (b.action === "group-last") {
    const rows = db
      .prepare(
        `SELECT m.seq,m.envelope,c.commit_hash,c.proof FROM room_messages m
         LEFT JOIN room_batches c ON c.room=m.room AND c.batch=m.batch
         WHERE m.room=? AND m.recipient=? ORDER BY m.seq DESC LIMIT 6`,
      )
      .all(d.room, b.id) as {
      seq: number;
      envelope: string;
      commit_hash: string | null;
      proof: string | null;
    }[];
    return res.json({
      messages: rows.map((x) => ({
        seq: x.seq,
        envelope: JSON.parse(x.envelope),
        ...(x.commit_hash ? { commit: x.commit_hash, commitProof: x.proof } : {}),
      })),
    });
  }
  if (b.action === "group-sync") {
    if (!Number.isSafeInteger(d.after) || d.after < 0)
      return fail(400, "Invalid cursor.");
    const query = () =>
      db
        .prepare(
          `SELECT m.seq,m.envelope,c.commit_hash,c.proof FROM room_messages m
         LEFT JOIN room_batches c ON c.room=m.room AND c.batch=m.batch
         WHERE m.room=? AND m.recipient=? AND m.seq>? ORDER BY m.seq LIMIT 50`,
        )
        .all(d.room, b.id, d.after) as {
        seq: number;
        envelope: string;
        commit_hash: string | null;
        proof: string | null;
      }[];
    let rows = query();
    const wait = waitMs(d.wait);
    if (!rows.length && wait) {
      await waitFor("r:" + d.room, wait, res, b.id);
      if (res.writableEnded || res.destroyed) return;
      rows = query();
    }
    return res.json({
      typing: typingFor("r:" + d.room, b.id),
      messages: rows.map((x) => ({
        seq: x.seq,
        envelope: JSON.parse(x.envelope),
        ...(x.commit_hash
          ? { commit: x.commit_hash, commitProof: x.proof }
          : {}),
      })),
    });
  }
  if (b.action === "group-send") {
    if (!expiresOK(d.expires)) return fail(400, "Invalid disappearing timer.");
    const r = deliverGroup(db, store, b.id, card, d);
    return r.status === 200 ? res.json({ ok: true }) : fail(r.status, r.error!);
  }
  return fail(404, "Unknown group action.");
  /**
   * A new roster version signed by the owner or an admin. Admins may rename, describe, add
   * and remove ordinary members; only the owner changes admins or removes an admin. Members who
   * left stay on the roster so a replayed old join can never bring them back.
   */
  function groupUpdate() {
    const room = db.prepare("SELECT * FROM rooms WHERE id=?").get(d.room) as RoomRow;
    const cur = members(d.room),
      curIds = cur.map((x) => x.id),
      admins0 = adminList(room.admins),
      version = room.version || 0;
    const ids = d.members,
      admins = d.admins;
    if (
      d.version === version &&
      d.proof === room.proof &&
      d.signer === room.signer
    )
      return res.json({ ok: true, version });
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > GROUP_MAX ||
      ids.some((x: unknown) => !idOK(x)) ||
      new Set(ids).size !== ids.length ||
      !Array.isArray(admins) ||
      admins.some((x: unknown) => !idOK(x)) ||
      new Set(admins).size !== admins.length ||
      typeof d.name !== "string" ||
      !d.name.trim() ||
      d.name !== d.name.trim() ||
      d.name.length > 60 ||
      typeof d.about !== "string" ||
      d.about !== d.about.trim() ||
      d.about.length > 300 ||
      d.signer !== b.id ||
      d.owner !== room.owner ||
      typeof d.proof !== "string"
    )
      return fail(400, `Invalid group change. Groups hold up to ${GROUP_MAX} members.`);
    if (d.version !== version + 1)
      return fail(409, "This group just changed. Refresh and try again.");
    const owner = b.id === room.owner;
    if (!owner && !admins0.includes(b.id))
      return fail(403, "Only the owner and admins can change this group.");
    if (!ids.includes(room.owner)) return fail(403, "The owner cannot be removed.");
    const left = cur.filter((x) => x.state === "left").map((x) => x.id);
    if (left.some((id) => !ids.includes(id)))
      return fail(400, "Members who left stay on the group record.");
    if (admins.some((a: string) => a === room.owner || !ids.includes(a) || left.includes(a)))
      return fail(400, "Admins must be current members.");
    const sameAdmins = canonical([...admins].sort()) === canonical([...admins0].sort());
    if (!owner && (!sameAdmins || (admins.length && d.adminsProof !== room.admins_proof)))
      return fail(403, "Only the owner can change admins.");
    const removed = curIds.filter((id) => !ids.includes(id)),
      added = ids.filter((id: string) => !curIds.includes(id));
    if (!owner && removed.some((id) => admins0.includes(id)))
      return fail(403, "Only the owner can remove an admin.");
    if (
      owner &&
      admins.length &&
      !verify(card, adminsBody(d.room, admins), d.adminsProof)
    )
      return fail(400, "Admin list signature rejected.");
    const body = {
      id: d.room,
      name: d.name,
      about: d.about,
      owner: room.owner,
      admins,
      version: d.version,
      signer: b.id,
    };
    if (!verify(card, rosterBody(body, ids), d.proof))
      return fail(400, "Group change signature rejected.");
    for (const id of added) {
      if (!db.prepare("SELECT id FROM accounts WHERE id=?").get(id))
        return fail(404, "Every member must register first.");
      if (!canMessage(db, id, b.id) || blocked(id, b.id))
        return fail(
          403,
          "Someone you picked only accepts messages from their contacts. Ask them to add you.",
        );
    }
    // Added members are invitations: they count toward a limit only when accepted, and
    // inviting a stranger spends a new-chat slot.
    if (store.newChat && added.some((id: string) => !store.newChat!(b.id, id)))
      return fail(429, "You have started too many new chats today. Try again tomorrow.");
    db.exec("BEGIN");
    try {
      db.prepare(
        "INSERT OR IGNORE INTO room_rosters(room,version,roster) VALUES(?,?,?)",
      ).run(d.room, version, JSON.stringify(snapshot(room, curIds)));
      db.prepare(
        "DELETE FROM room_rosters WHERE room=? AND version<=?",
      ).run(d.room, version - 200);
      db.prepare(
        "UPDATE rooms SET name=?,about=?,version=?,signer=?,admins=?,admins_proof=?,proof=? WHERE id=?",
      ).run(
        d.name,
        d.about,
        d.version,
        b.id,
        JSON.stringify([...admins].sort()),
        admins.length ? d.adminsProof : null,
        d.proof,
        d.room,
      );
      for (const id of removed) {
        db.prepare("DELETE FROM room_members WHERE room=? AND identity=?").run(d.room, id);
        db.prepare("DELETE FROM room_messages WHERE room=? AND recipient=?").run(d.room, id);
      }
      for (const id of added)
        db.prepare(
          "INSERT INTO room_members(room,identity,state,since) VALUES(?,?,'invited',?)",
        ).run(d.room, id, Date.now());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    wake("r:" + d.room);
    for (const id of new Set([...curIds, ...added])) wake("u:" + id);
    return res.json({ ok: true, version: d.version });
  }
}

/** Stores a verified group batch for every active member. Scheduled deliveries skip the clock check. */
export function deliverGroup(
  db: DatabaseSync,
  store: Storage,
  sender: string,
  card: Card,
  d: any,
  scheduled = false,
): { status: number; error?: string } {
  if (!roomOK(d?.room)) return { status: 400, error: "Invalid group." };
  const fresh = store.freshTime || (() => true);
  const blocked = (a: string, c: string) =>
    !!db
      .prepare(
        "SELECT owner FROM blocks WHERE (owner=? AND sender=?) OR (owner=? AND sender=?)",
      )
      .get(a, c, c, a);
  const members = (room: string) =>
    db
      .prepare(
        "SELECT identity AS id,state,proof FROM room_members WHERE room=? ORDER BY identity",
      )
      .all(room) as Member[];
  const room = db.prepare("SELECT owner FROM rooms WHERE id=?").get(d.room) as
    { owner: string } | undefined;
  if (!room) return { status: 404, error: "Group not found." };
  const owner = room.owner;
  // Legacy active rows without a signed join are excluded until that member's client
  // re-joins with a signature (clients do this automatically).
  const active = (members(d.room) as (Member & { proof: string | null })[])
    .filter((x) => x.state === "active" && (x.proof || x.id === owner))
    .map((x) => x.id);
  if (!active.includes(sender))
    return { status: 403, error: "Rejoin this group before sending." };
  const es = d.envelopes as Envelope[];
  if (
    !roomOK(d.batch) ||
    !Array.isArray(es) ||
    es.length !== active.length ||
    canonical(es.map((e) => e?.to).sort()) !== canonical(active) ||
    es.some(
      (e) =>
        !verifyEnvelope(e, card) ||
        e.from !== sender ||
        (!scheduled && !fresh(e.time)),
    ) ||
    typeof d.commit !== "string" ||
    !/^[a-f0-9]{64}$/.test(d.commit) ||
    !verify(card, batchBody(d.room, d.batch, d.commit), d.commitProof)
  )
    return {
      status: 400,
      error:
        "Send a signed encrypted copy to every active member. Refresh membership and retry.",
    };
  if (active.some((id) => blocked(sender, id)))
    return { status: 403, error: "A block prevents delivery to this group." };
  const prior = db
    .prepare(
      "SELECT envelope FROM room_messages WHERE room=? AND batch=? ORDER BY recipient",
    )
    .all(d.room, d.batch) as { envelope: string }[];
  if (prior.length)
    return canonical(prior.map((x) => JSON.parse(x.envelope))) ===
      canonical([...es].sort((a, c) => a.to.localeCompare(c.to)))
      ? { status: 200 }
      : { status: 409, error: "Message batch conflict." };
  // Rolling retention per group and fair eviction across groups instead of a permanent cap.
  db.exec("BEGIN");
  try {
    for (const e of es) {
      const json = JSON.stringify(e);
      db.prepare(
        "INSERT INTO room_messages(room,batch,sender,recipient,envelope,size,expires) VALUES(?,?,?,?,?,?,?)",
      ).run(
        d.room,
        d.batch,
        sender,
        e.to,
        json,
        json.length,
        d.expires ?? null,
      );
    }
    db.prepare(
      "INSERT INTO room_batches(room,batch,sender,commit_hash,proof) VALUES(?,?,?,?,?)",
    ).run(d.room, d.batch, sender, d.commit, d.commitProof);
    store.trim("room_messages", "room=?", [d.room], 8000, 40000000);
    store.fairEvict("room_messages", 512000000);
    db.exec(
      "DELETE FROM room_batches WHERE NOT EXISTS (SELECT 1 FROM room_messages m WHERE m.room=room_batches.room AND m.batch=room_batches.batch)",
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  wake("r:" + d.room);
  for (const e of es) wake("u:" + e.to);
  if (d.silent !== true)
    store.notify?.(
      active.filter((id) => id !== sender),
      d.room,
      "message",
    );
  return { status: 200 };
}
