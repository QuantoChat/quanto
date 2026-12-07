import type { DatabaseSync } from "node:sqlite";
import type { Response } from "express";
import {
  verify,
  verifyEnvelope,
  validateContent,
  type RequestBody,
  type Card,
  type Envelope,
} from "../src/crypto.ts";
import {
  channelBody,
  accessBody,
  revokeBody,
  validPost,
} from "../src/channelProtocol.ts";
import type { Storage } from "./social.ts";
export const channelActions = [
  "channel-list",
  "channel-create",
  "channel-info",
  "channel-follow",
  "channel-member",
  "channel-post",
  "channel-feed",
  "channel-remove",
  "channel-leave",
  "channel-delete",
];
const envNum = (k: string, d: number) => {
  const n = Number(process.env[k]);
  return Number.isFinite(n) && n > 0 ? n : d;
};
/** Active followers per channel, and open (pending) access requests per private channel. */
export const CHANNEL_LIMITS = () => ({
  followers: envNum("QUANTO_CHANNEL_FOLLOWERS", 1000),
  pending: envNum("QUANTO_CHANNEL_PENDING", 200),
});
export function channelSchema(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS channel_members(channel TEXT NOT NULL, member TEXT NOT NULL, state TEXT NOT NULL, grant TEXT, PRIMARY KEY(channel,member)); CREATE TABLE IF NOT EXISTS channel_posts(seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, channel TEXT NOT NULL, body TEXT NOT NULL); CREATE INDEX IF NOT EXISTS channel_posts_lookup ON channel_posts(channel,seq)",
  );
  for (const sql of [
    "ALTER TABLE channel_members ADD COLUMN revoke TEXT",
    "ALTER TABLE channel_posts ADD COLUMN size INTEGER",
    "ALTER TABLE channel_posts ADD COLUMN sender TEXT",
  ])
    try {
      db.exec(sql);
    } catch {}
  db.exec(
    "UPDATE channel_posts SET size=length(body) WHERE size IS NULL; UPDATE channel_posts SET sender=(SELECT owner FROM channels WHERE id=channel_posts.channel) WHERE sender IS NULL",
  );
}
export function channels(
  db: DatabaseSync,
  b: RequestBody,
  card: Card,
  res: Response,
  store: Storage,
) {
  const d = b.data as any;
  function describe(row: any) {
    const c = JSON.parse(row.body);
    const owner = db
      .prepare("SELECT card FROM accounts WHERE id=?")
      .get(row.owner) as any;
    const m = db
      .prepare("SELECT state FROM channel_members WHERE channel=? AND member=?")
      .get(row.id, b.id) as any;
    return {
      ...c,
      card: JSON.parse(owner.card),
      state: m?.state,
      count: (
        db
          .prepare(
            "SELECT count(*) AS n FROM channel_members WHERE channel=? AND state='active'",
          )
          .get(row.id) as any
      ).n,
    };
  }
  if (b.action === "channel-list") {
    const q =
      typeof d?.query === "string"
        ? d.query.trim().replace(/^@/, "").slice(0, 60).toLowerCase()
        : "";
    return res.json({
      channels: db
        .prepare(
          "SELECT * FROM channels WHERE handle LIKE ? ESCAPE '!' OR lower(json_extract(body,'$.name')) LIKE ? ESCAPE '!' ORDER BY rowid DESC LIMIT 50",
        )
        .all(
          "%" + q.replace(/[!%_]/g, (ch: string) => "!" + ch) + "%",
          "%" + q.replace(/[!%_]/g, (ch: string) => "!" + ch) + "%",
        )
        .map(describe),
    });
  }
  if (b.action === "channel-create") {
    const c = d;
    if (
      !c ||
      typeof c.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(c.id) ||
      c.owner !== b.id ||
      typeof c.name !== "string" ||
      !c.name.trim() ||
      c.name.length > 60 ||
      typeof c.handle !== "string" ||
      !/^[a-z][a-z0-9_]{3,23}$/.test(c.handle) ||
      !["public", "private"].includes(c.visibility) ||
      !verify(card, channelBody(c), c.proof)
    )
      return res.status(400).json({ error: "Invalid channel details." });
    if (
      (
        db
          .prepare("SELECT count(*) AS n FROM channels WHERE owner=?")
          .get(b.id) as any
      ).n >= 10
    )
      return res
        .status(429)
        .json({ error: "You can create up to 10 channels." });
    // No relay-wide channel count (it could be filled and closed for everyone): the per-owner
    // limit above applies, and owners can delete channels (channel-delete).
    if (
      db
        .prepare("SELECT id FROM channels WHERE handle=? OR id=?")
        .get(c.handle, c.id)
    )
      return res.status(409).json({ error: "That channel handle is taken." });
    db.exec("BEGIN");
    try {
      db.prepare("INSERT INTO channels VALUES(?,?,?,?)").run(
        c.id,
        c.handle,
        b.id,
        JSON.stringify(c),
      );
      db.prepare("INSERT INTO channel_members(channel,member,state,grant) VALUES(?,?,?,NULL)").run(
        c.id,
        b.id,
        "active",
      );
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return res.json({ ok: true, id: c.id });
  }
  if (typeof d?.channel !== "string")
    return res.status(400).json({ error: "Choose a channel." });
  const row = db
    .prepare("SELECT * FROM channels WHERE id=?")
    .get(d.channel) as any;
  if (!row) return res.status(404).json({ error: "Channel not found." });
  const c = JSON.parse(row.body),
    owner = db
      .prepare("SELECT card FROM accounts WHERE id=?")
      .get(row.owner) as any;
  const m = db
    .prepare("SELECT state FROM channel_members WHERE channel=? AND member=?")
    .get(row.id, b.id) as any;
  if (b.action === "channel-info") {
    return res.json({
      channel: describe(row),
      members:
        b.id === row.owner
          ? db
              .prepare(
                "SELECT member AS id,state,grant,revoke FROM channel_members WHERE channel=?",
              )
              .all(row.id)
          : [],
    });
  }
  if (b.action === "channel-follow") {
    if (m) return res.json({ ok: true, state: m.state });
    const state = c.visibility === "public" ? "active" : "pending";
    // Only rows in the same state count: removed members and stale requests never use up
    // follower slots.
    const lim = CHANNEL_LIMITS();
    if (
      (
        db
          .prepare("SELECT count(*) AS n FROM channel_members WHERE channel=? AND state=?")
          .get(row.id, state) as any
      ).n >= (state === "active" ? lim.followers : lim.pending)
    )
      return res
        .status(507)
        .json({
          error:
            state === "active"
              ? "Subscriber capacity reached."
              : "This channel has too many open requests. Try again later.",
        });
    db.prepare("INSERT INTO channel_members(channel,member,state,grant) VALUES(?,?,?,NULL)").run(
      row.id,
      b.id,
      state,
    );
    return res.json({ ok: true, state });
  }
  if (b.action === "channel-member") {
    if (b.id !== row.owner || c.visibility !== "private")
      return res
        .status(403)
        .json({ error: "Only the private channel owner can approve members." });
    if (
      typeof d.member !== "string" ||
      !verify(card, accessBody(row.id, d.member), d.grant)
    )
      return res.status(400).json({ error: "Invalid membership approval." });
    const pending = db
      .prepare("SELECT state FROM channel_members WHERE channel=? AND member=?")
      .get(row.id, d.member) as any;
    if (pending?.state !== "pending")
      return res.status(400).json({ error: "No pending request." });
    if (
      (
        db
          .prepare(
            "SELECT count(*) AS n FROM channel_members WHERE channel=? AND state='active'",
          )
          .get(row.id) as any
      ).n >= 8
    )
      return res
        .status(507)
        .json({
          error:
            "Private channels currently support 8 members including the owner.",
        });
    db.prepare(
      "UPDATE channel_members SET state='active',grant=? WHERE channel=? AND member=?",
    ).run(d.grant, row.id, d.member);
    return res.json({ ok: true });
  }
  if (b.action === "channel-leave") {
    if (b.id === row.owner)
      return res.status(400).json({ error: "Owners cannot leave their channel." });
    if (!m) return res.json({ ok: true });
    // Removed members stay recorded so they cannot simply re-request access.
    if (m.state !== "removed")
      db.prepare("DELETE FROM channel_members WHERE channel=? AND member=?").run(
        row.id,
        b.id,
      );
    return res.json({ ok: true });
  }
  if (b.action === "channel-delete") {
    if (b.id !== row.owner)
      return res.status(403).json({ error: "Only the owner can delete this channel." });
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM channel_posts WHERE channel=?").run(row.id);
      db.prepare("DELETE FROM channel_members WHERE channel=?").run(row.id);
      db.prepare("DELETE FROM channels WHERE id=?").run(row.id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return res.json({ ok: true });
  }
  if (b.action === "channel-remove") {
    if (b.id !== row.owner || c.visibility !== "private")
      return res
        .status(403)
        .json({ error: "Only the private channel owner can remove members." });
    if (
      typeof d.member !== "string" ||
      d.member === b.id ||
      !verify(card, revokeBody(row.id, d.member), d.proof)
    )
      return res.status(400).json({ error: "Invalid removal." });
    const target = db
      .prepare("SELECT state FROM channel_members WHERE channel=? AND member=?")
      .get(row.id, d.member) as any;
    if (!target) return res.status(404).json({ error: "Not a member." });
    db.prepare(
      "UPDATE channel_members SET state='removed',revoke=? WHERE channel=? AND member=?",
    ).run(d.proof, row.id, d.member);
    return res.json({ ok: true });
  }
  if (b.action === "channel-feed") {
    if (c.visibility === "private" && m?.state !== "active")
      return res
        .status(403)
        .json({ error: "Request access to read this private channel." });
    return res.json({
      posts: db
        .prepare(
          "SELECT body FROM channel_posts WHERE channel=? ORDER BY seq DESC LIMIT 50",
        )
        .all(row.id)
        .reverse()
        .map((p: any) => JSON.parse(p.body)),
    });
  }
  if (b.action === "channel-post") {
    const p = d.post;
    if (b.id !== row.owner)
      return res.status(403).json({ error: "Only the owner can publish." });
    if (
      !p ||
      p.channel !== row.id ||
      typeof p.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(p.id) ||
      !Number.isSafeInteger(p.time) ||
      Math.abs(Date.now() - p.time) > 120000 ||
      !validPost(p, card) ||
      JSON.stringify(p).length > 2400000
    )
      return res.status(400).json({ error: "Invalid channel post." });
    if (c.visibility === "public") {
      if (!p.content || p.packets)
        return res.status(400).json({ error: "Public post content required." });
      validateContent(p.content);
      // Inline attachments stay small; larger files travel as encrypted blob references.
      if (
        (p.content.file?.data !== undefined && p.content.file.size > 32768) ||
        p.content.text.length > 3000
      )
        return res.status(400).json({
          error:
            "Use up to 3,000 characters and 32 KB inline attachments.",
        });
    } else {
      if (p.content || !Array.isArray(p.packets))
        return res
          .status(400)
          .json({ error: "Private posts must be encrypted." });
      const members = db
        .prepare(
          "SELECT member FROM channel_members WHERE channel=? AND state='active'",
        )
        .all(row.id)
        .map((r: any) => r.member)
        .sort();
      const recipients = p.packets.map((e: Envelope) => e.to).sort();
      if (
        JSON.stringify(members) !== JSON.stringify(recipients) ||
        p.packets.some(
          (e: Envelope) => e.from !== b.id || !verifyEnvelope(e, card),
        )
      )
        return res
          .status(400)
          .json({
            error: "Encrypted recipients do not match channel membership.",
          });
    }
    const old = db
      .prepare("SELECT body FROM channel_posts WHERE id=?")
      .get(p.id) as any;
    if (old)
      return old.body === JSON.stringify(p)
        ? res.json({ ok: true })
        : res.status(409).json({ error: "Post ID already used." });
    if (
      c.visibility === "private" &&
      p.packets.some(
        (e: Envelope) => Math.abs(Date.now() - e.time) > 900000,
      )
    )
      return res.status(400).json({ error: "Invalid channel post time." });
    // Rolling retention per channel and fair eviction across channels.
    const json = JSON.stringify(p);
    db.exec("BEGIN");
    try {
      db.prepare(
        "INSERT INTO channel_posts(id,channel,body,size,sender) VALUES(?,?,?,?,?)",
      ).run(p.id, row.id, json, json.length, b.id);
      store.trim("channel_posts", "channel=?", [row.id], 1000, 40000000);
      store.fairEvict("channel_posts", 512000000);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return res.json({ ok: true });
  }
  return res.status(404).json({ error: "Unknown channel action." });
}
