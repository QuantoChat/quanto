import type { DatabaseSync } from "node:sqlite";
import type { Response } from "express";
import { verify, type Card, type RequestBody } from "../src/crypto.ts";
export const receiptActions = ["read", "read-receipts"];
export function receiptSchema(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS receipts(seq INTEGER PRIMARY KEY, peer TEXT NOT NULL, reader TEXT NOT NULL, stamp INTEGER NOT NULL, body TEXT NOT NULL); CREATE INDEX IF NOT EXISTS receipts_peer ON receipts(peer,seq); CREATE INDEX IF NOT EXISTS receipts_reader ON receipts(reader,stamp); CREATE TABLE IF NOT EXISTS read_ids(reader TEXT NOT NULL, id TEXT NOT NULL, stamp INTEGER NOT NULL, PRIMARY KEY(reader,id))",
  );
}
export function receipts(
  db: DatabaseSync,
  b: RequestBody,
  card: Card,
  res: Response,
) {
  if (b.action === "read-receipts") {
    const after = Number((b.data as any)?.after || 0);
    if (!Number.isSafeInteger(after) || after < 0)
      return res.status(400).json({ error: "Invalid cursor." });
    return res.json({
      receipts: db
        .prepare(
          "SELECT seq,body FROM receipts WHERE peer=? AND seq>? ORDER BY seq LIMIT 100",
        )
        .all(b.id, after)
        .map((r: any) => ({ seq: r.seq, ...JSON.parse(r.body) })),
    });
  }
  const r = b.data as any;
  if (
    !r ||
    r.reader !== b.id ||
    typeof r.peer !== "string" ||
    r.peer === b.id ||
    !Array.isArray(r.ids) ||
    r.ids.length < 1 ||
    r.ids.length > 100 ||
    r.ids.some((id: any) => typeof id !== "string" || id.length !== 36) ||
    !Number.isSafeInteger(r.time) ||
    Math.abs(Date.now() - r.time) > 120000 ||
    !verify(
      card,
      {
        domain: "quanto.read.v1",
        reader: r.reader,
        peer: r.peer,
        ids: r.ids,
        time: r.time,
      },
      r.proof,
    )
  )
    return res.status(400).json({ error: "Invalid read receipt." });
  for (const id of r.ids)
    if (
      !db
        .prepare(
          "SELECT id FROM messages WHERE id=? AND sender=? AND recipient=?",
        )
        .get(id, r.peer, b.id)
    )
      return res
        .status(403)
        .json({ error: "Receipt is not for your incoming message." });
  if (
    db
      .prepare(
        "SELECT owner FROM blocks WHERE (owner=? AND sender=?) OR (owner=? AND sender=?)",
      )
      .get(b.id, r.peer, r.peer, b.id)
  )
    return res.status(403).json({ error: "Contact is blocked." });
  const month = Date.now() - 30 * 86400000;
  db.prepare("DELETE FROM receipts WHERE stamp<?").run(month);
  db.prepare("DELETE FROM read_ids WHERE stamp<?").run(month);
  // Each message is receipted once; repeats are accepted but not stored again.
  const fresh = r.ids.filter(
    (id: string) =>
      !db.prepare("SELECT 1 FROM read_ids WHERE reader=? AND id=?").get(b.id, id),
  );
  if (!fresh.length) return res.json({ ok: true });
  // Per-reader quota instead of one global cap that any user could exhaust for everyone.
  const mine = (
    db
      .prepare("SELECT count(*) AS n FROM read_ids WHERE reader=?")
      .get(b.id) as any
  ).n;
  if (mine + fresh.length > 20000)
    return res.status(507).json({ error: "Receipt capacity reached." });
  db.exec("BEGIN");
  try {
    const mark = db.prepare(
      "INSERT OR IGNORE INTO read_ids(reader,id,stamp) VALUES(?,?,?)",
    );
    for (const id of fresh) mark.run(b.id, id, r.time);
    db.prepare(
      "INSERT INTO receipts(peer,reader,stamp,body) VALUES(?,?,?,?)",
    ).run(r.peer, b.id, r.time, JSON.stringify(r));
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return res.json({ ok: true });
}
