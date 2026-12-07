import type { DatabaseSync } from "node:sqlite";

/**
 * Running byte totals per stored table and per sender. Triggers keep them exact on every
 * insert and delete path (trim, fair eviction, expiry, unsend, clear-chat, group delete), so
 * quota checks and eviction never scan whole tables. Rebuilt once at startup.
 */
export const TRACKED = ["messages", "room_messages", "channel_posts", "scheduled"] as const;
export type Tracked = (typeof TRACKED)[number];

export function totalsSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS table_bytes(tbl TEXT PRIMARY KEY, bytes INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS sender_bytes(tbl TEXT NOT NULL, sender TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(tbl,sender));
 CREATE INDEX IF NOT EXISTS sender_bytes_top ON sender_bytes(tbl, bytes);
 CREATE INDEX IF NOT EXISTS room_messages_sender ON room_messages(sender, seq);
 CREATE INDEX IF NOT EXISTS channel_posts_sender ON channel_posts(sender, seq);`);
  for (const t of TRACKED) {
    const add = (row: "NEW") => `INSERT INTO sender_bytes(tbl,sender,bytes)
        SELECT '${t}', ${row}.sender, coalesce(${row}.size,0) WHERE ${row}.sender IS NOT NULL
        ON CONFLICT(tbl,sender) DO UPDATE SET bytes=bytes+excluded.bytes;`;
    const sub = `UPDATE sender_bytes SET bytes=bytes-coalesce(OLD.size,0) WHERE tbl='${t}' AND sender=OLD.sender;
      DELETE FROM sender_bytes WHERE tbl='${t}' AND sender=OLD.sender AND bytes<=0;`;
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${t}_bytes_ins AFTER INSERT ON ${t} BEGIN
      INSERT INTO table_bytes(tbl,bytes) VALUES('${t}',coalesce(NEW.size,0))
        ON CONFLICT(tbl) DO UPDATE SET bytes=bytes+excluded.bytes;
      ${add("NEW")}
    END;
    CREATE TRIGGER IF NOT EXISTS ${t}_bytes_del AFTER DELETE ON ${t} BEGIN
      UPDATE table_bytes SET bytes=bytes-coalesce(OLD.size,0) WHERE tbl='${t}';
      ${sub}
    END;
    CREATE TRIGGER IF NOT EXISTS ${t}_bytes_upd AFTER UPDATE OF size,sender ON ${t} BEGIN
      UPDATE table_bytes SET bytes=bytes-coalesce(OLD.size,0)+coalesce(NEW.size,0) WHERE tbl='${t}';
      ${sub}
      ${add("NEW")}
    END;`);
  }
  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM table_bytes; DELETE FROM sender_bytes");
    for (const t of TRACKED) {
      db.exec(
        `INSERT INTO table_bytes(tbl,bytes) SELECT '${t}', coalesce(sum(size),0) FROM ${t}`,
      );
      db.exec(
        `INSERT INTO sender_bytes(tbl,sender,bytes) SELECT '${t}', sender, sum(size) FROM ${t}
         WHERE sender IS NOT NULL GROUP BY sender HAVING sum(size)>0`,
      );
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export const tableBytes = (db: DatabaseSync, t: Tracked) =>
  (
    db.prepare("SELECT bytes FROM table_bytes WHERE tbl=?").get(t) as
      | { bytes: number }
      | undefined
  )?.bytes ?? 0;
export const senderTotal = (db: DatabaseSync, t: Tracked, sender: string) =>
  (
    db
      .prepare("SELECT bytes FROM sender_bytes WHERE tbl=? AND sender=?")
      .get(t, sender) as { bytes: number } | undefined
  )?.bytes ?? 0;
export const topSender = (db: DatabaseSync, t: Tracked) =>
  (
    db
      .prepare(
        "SELECT sender FROM sender_bytes WHERE tbl=? ORDER BY bytes DESC LIMIT 1",
      )
      .get(t) as { sender: string } | undefined
  )?.sender;
