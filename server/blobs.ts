import type { DatabaseSync } from "node:sqlite";
import type { Response } from "express";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  statSync,
  statfsSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import type { RequestBody } from "../src/crypto.ts";
import {
  BLOB_CIPHER_CHUNK,
  BLOB_ID,
  BLOB_MAX_BYTES,
  BLOB_OVERHEAD,
  blobChunks,
  blobCipherBytes,
  formatBytes,
} from "../src/fileRef.ts";

/**
 * Encrypted file store. Clients encrypt every file with a fresh AES-256-GCM key before upload;
 * the relay only ever holds ciphertext chunks on disk and size/time metadata in SQLite.
 */
export const blobActions = ["blob-put", "blob-done", "blob-get", "blob-delete"];
const GiB = 1024 ** 3;
export type BlobConfig = {
  dir: string;
  /** Largest plaintext file accepted. */
  maxFile: number;
  /** Stored ciphertext bytes per sender (oldest evicted first). */
  senderBytes: number;
  senderFiles: number;
  /** Finished ciphertext bytes for the whole relay (largest sender evicted first, at completion). */
  totalBytes: number;
  /**
   * Bytes actually received for unfinished uploads, relay-wide. Kept separate so that uploads
   * which never finish cannot push anyone's finished files out.
   */
  pendingTotal: number;
  /** Lifetime after an upload completes. */
  ttl: number;
  /** Lifetime of an unfinished upload. */
  pendingTtl: number;
  maxPending: number;
  newPerHour: number;
  uploadBytesPerHour: number;
  downloadBytesPerHour: number;
  /** blob-put / blob-get requests per account per minute. */
  requestsPerMinute: number;
  /** New uploads are refused when free disk space would drop below this. */
  diskReserve: number;
};
export function blobConfig(env: NodeJS.ProcessEnv = process.env): BlobConfig {
  const n = (k: string, d: number, min = 1) => {
    const v = Number(env[k]);
    return Number.isFinite(v) && v >= min ? v : d;
  };
  const maxFile = Math.min(n("QUANTO_BLOB_MAX_BYTES", BLOB_MAX_BYTES), BLOB_MAX_BYTES);
  // A maximum-size file must always fit in one sender's quota, and that quota in the total.
  const senderBytes = Math.max(n("QUANTO_BLOB_SENDER_BYTES", GiB), blobCipherBytes(maxFile));
  const totalBytes = Math.max(n("QUANTO_BLOB_TOTAL_BYTES", 4 * GiB), senderBytes);
  return {
    dir: resolve(env.QUANTO_BLOBS || "data/blobs"),
    maxFile,
    senderBytes,
    senderFiles: n("QUANTO_BLOB_SENDER_FILES", 2000),
    totalBytes,
    // A maximum-size upload must always fit in the pending pool.
    pendingTotal: Math.max(
      n("QUANTO_BLOB_PENDING_TOTAL_BYTES", Math.floor(totalBytes / 4)),
      blobCipherBytes(maxFile),
    ),
    ttl: n("QUANTO_BLOB_TTL_DAYS", 30) * 86400000,
    pendingTtl: n("QUANTO_BLOB_PENDING_MINUTES", 60) * 60000,
    maxPending: n("QUANTO_BLOB_PENDING_PER_SENDER", 4),
    newPerHour: n("QUANTO_BLOB_NEW_PER_HOUR", 200),
    uploadBytesPerHour: n("QUANTO_BLOB_UPLOAD_BYTES_PER_HOUR", 2 * GiB),
    downloadBytesPerHour: n("QUANTO_BLOB_DOWNLOAD_BYTES_PER_HOUR", 10 * GiB),
    requestsPerMinute: n("QUANTO_BLOB_REQUESTS_PER_MINUTE", 300),
    diskReserve: n("QUANTO_BLOB_DISK_RESERVE_BYTES", 2 * GiB, 0),
  };
}
type Budget = (
  bucket: string,
  limit: number,
  window?: number,
) => { allowed: boolean; retry: number };
type Row = {
  id: string;
  sender: string;
  total: number;
  size: number;
  received: number;
  created: number;
  done: number | null;
  expires: number;
};
export type BlobResult = {
  status: number;
  body: Record<string, unknown>;
  data?: Buffer;
  retry?: number;
};
const ok = (body: Record<string, unknown> = {}): BlobResult => ({
  status: 200,
  body: { ok: true, ...body },
});
const fail = (
  status: number,
  error: string,
  extra: Record<string, unknown> = {},
): BlobResult => ({ status, body: { error, ...extra } });
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const index = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
class Full extends Error {}

export class BlobStore {
  /** False when the blob directory cannot be created; blob actions then answer 503. */
  readonly ready: boolean;
  private lastOrphanSweep = 0;
  constructor(
    private db: DatabaseSync,
    readonly cfg: BlobConfig,
    private budget: Budget = () => ({ allowed: true, retry: 1 }),
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS blobs (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, sender TEXT NOT NULL, total INTEGER NOT NULL, size INTEGER NOT NULL, received INTEGER NOT NULL, created INTEGER NOT NULL, done INTEGER, expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS blobs_sender ON blobs(sender, seq); CREATE INDEX IF NOT EXISTS blobs_expires ON blobs(expires)",
    );
    let ready = true;
    try {
      mkdirSync(cfg.dir, { recursive: true, mode: 0o700 });
    } catch (e) {
      ready = false;
      console.error("Quanto file storage unavailable:", (e as Error).message);
    }
    this.ready = ready;
    if (ready) this.sweep(Date.now(), true);
  }
  /** Only 32-hex-character ids ever reach the filesystem. */
  path(id: string) {
    if (typeof id !== "string" || !BLOB_ID.test(id)) throw Error("Invalid file id.");
    const p = join(this.cfg.dir, id);
    if (!p.startsWith(this.cfg.dir + sep)) throw Error("Invalid file path.");
    return p;
  }
  private row(id: string) {
    return this.db.prepare("SELECT * FROM blobs WHERE id=?").get(id) as
      | Row
      | undefined;
  }
  usage(sender?: string) {
    return (
      sender
        ? this.db
            .prepare(
              "SELECT coalesce(sum(size),0) AS bytes, count(*) AS files FROM blobs WHERE sender=?",
            )
            .get(sender)
        : this.db
            .prepare(
              "SELECT coalesce(sum(size),0) AS bytes, count(*) AS files FROM blobs",
            )
            .get()
    ) as { bytes: number; files: number };
  }
  private unlink(ids: string[]) {
    for (const id of ids)
      try {
        unlinkSync(this.path(id));
      } catch {}
  }
  /** Bytes received so far by unfinished uploads (the last chunk may be shorter). */
  private pendingBytes() {
    return (
      this.db
        .prepare(
          "SELECT coalesce(sum(min(received*?,size)),0) AS b FROM blobs WHERE done IS NULL",
        )
        .get(BLOB_CIPHER_CHUNK) as { b: number }
    ).b;
  }
  /**
   * Makes room in the pending pool for `bytes` more received bytes: the oldest unfinished upload
   * of whoever has the most unfinished bytes is dropped. Finished files are never touched.
   * Rows are deleted here; the caller unlinks `dropped` (after committing, inside a transaction).
   */
  private admitPending(bytes: number): { ok: boolean; dropped: string[] } {
    const dropped: string[] = [];
    while (this.pendingBytes() + bytes > this.cfg.pendingTotal) {
      const top = this.db
        .prepare(
          "SELECT sender FROM blobs WHERE done IS NULL GROUP BY sender ORDER BY sum(min(received*?,size)) DESC LIMIT 1",
        )
        .get(BLOB_CIPHER_CHUNK) as { sender: string } | undefined;
      const victim =
        top &&
        (this.db
          .prepare(
            "SELECT id FROM blobs WHERE sender=? AND done IS NULL ORDER BY seq LIMIT 1",
          )
          .get(top.sender) as { id: string } | undefined);
      if (!victim) return { ok: false, dropped };
      this.db.prepare("DELETE FROM blobs WHERE id=?").run(victim.id);
      dropped.push(victim.id);
    }
    return { ok: true, dropped };
  }
  private forget(ids: string[]) {
    const del = this.db.prepare("DELETE FROM blobs WHERE id=?");
    for (const id of ids) del.run(id);
    this.unlink(ids);
  }
  private write(id: string, offset: number, data: Buffer) {
    let fd: number | undefined;
    try {
      fd = openSync(
        this.path(id),
        constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW,
        0o600,
      );
      for (let done = 0; done < data.length; )
        done += writeSync(fd, data, done, data.length - done, offset + done);
      return true;
    } catch {
      return false;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  private read(id: string, offset: number, length: number) {
    let fd: number | undefined;
    try {
      fd = openSync(this.path(id), constants.O_RDONLY | constants.O_NOFOLLOW);
      const buf = Buffer.alloc(length);
      for (let got = 0; got < length; ) {
        const n = readSync(fd, buf, got, length - got, offset + got);
        if (!n) return null;
        got += n;
      }
      return buf;
    } catch {
      return null;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  /** Deletes expired and abandoned uploads; hourly, also stray files and rows without files. */
  sweep(now = Date.now(), full = false) {
    if (!this.ready) return;
    const expired = this.db
      .prepare("SELECT id FROM blobs WHERE expires<=? LIMIT 500")
      .all(now)
      .map((r) => (r as { id: string }).id);
    if (expired.length) this.forget(expired);
    if (!full && now - this.lastOrphanSweep < 3600000) return;
    this.lastOrphanSweep = now;
    const known = new Set(
      this.db
        .prepare("SELECT id FROM blobs")
        .all()
        .map((r) => (r as { id: string }).id),
    );
    let names: string[] = [];
    try {
      names = readdirSync(this.cfg.dir);
    } catch {}
    for (const name of names)
      if (BLOB_ID.test(name) && !known.has(name))
        try {
          if (now - statSync(join(this.cfg.dir, name)).mtimeMs > 60000)
            unlinkSync(join(this.cfg.dir, name));
        } catch {}
    // e.g. a database restored from backup without its blob directory.
    const missing = [...known].filter((id) => !existsSync(this.path(id)));
    if (missing.length) this.forget(missing);
  }
  private get uploadLimit() {
    return Math.ceil(this.cfg.uploadBytesPerHour / BLOB_CIPHER_CHUNK);
  }
  private gone() {
    return fail(
      404,
      "This file is no longer on the relay. Files are kept for " +
        Math.round(this.cfg.ttl / 86400000) +
        " days after sending.",
      { code: "expired" },
    );
  }
  private unavailable() {
    return fail(503, "File storage is not available on this relay.");
  }
  /** Creates (index 0) or appends one chunk. Chunks must arrive in order; identical retries are accepted. */
  put(sender: string, d: any, chunk: unknown, now = Date.now()): BlobResult {
    if (!this.ready) return this.unavailable();
    if (
      !d ||
      typeof d !== "object" ||
      typeof d.id !== "string" ||
      !BLOB_ID.test(d.id) ||
      !index(d.index) ||
      !Number.isSafeInteger(d.total) ||
      !Number.isSafeInteger(d.bytes) ||
      d.total < 1 ||
      d.index >= d.total ||
      typeof d.digest !== "string" ||
      !DIGEST.test(d.digest)
    )
      return fail(400, "Invalid file upload.");
    const { id, total, bytes } = d as { id: string; total: number; bytes: number };
    const at: number = d.index,
      plain = bytes - total * BLOB_OVERHEAD;
    if (plain < 0 || blobChunks(plain) !== total)
      return fail(400, "Invalid file upload.");
    if (plain > this.cfg.maxFile)
      return fail(
        413,
        "Files can be up to " + formatBytes(this.cfg.maxFile) + " on this relay.",
        { code: "too-large" },
      );
    const length =
      at < total - 1 ? BLOB_CIPHER_CHUNK : bytes - (total - 1) * BLOB_CIPHER_CHUNK;
    if (
      typeof chunk !== "string" ||
      chunk.length !== 4 * Math.ceil(length / 3) ||
      !B64.test(chunk)
    )
      return fail(400, "Invalid file chunk.");
    const data = Buffer.from(chunk, "base64");
    if (
      data.length !== length ||
      createHash("sha256").update(data).digest("hex") !== d.digest
    )
      return fail(400, "File chunk does not match its signed digest.");
    this.sweep(now);
    const row = this.row(id);
    if (!row) {
      if (at !== 0)
        return fail(
          404,
          "This upload expired or was removed. Attach the file again.",
          { code: "missing" },
        );
      return this.create(sender, id, total, bytes, data, now);
    }
    if (row.sender !== sender)
      return fail(409, "This file ID is already in use.");
    if (row.total !== total || row.size !== bytes)
      return fail(409, "Upload size changed. Attach the file again.");
    if (at < row.received)
      return this.read(id, at * BLOB_CIPHER_CHUNK, length)?.equals(data)
        ? ok({ received: row.received })
        : fail(409, "This chunk was already uploaded with different content.");
    if (at > row.received)
      return fail(409, "File chunks arrived out of order.", {
        code: "order",
        received: row.received,
      });
    const quota = this.budget("blob-up:" + sender, this.uploadLimit, 3600000);
    if (!quota.allowed)
      return {
        ...fail(429, "Hourly upload limit reached. Try again later."),
        retry: quota.retry,
      };
    const room = this.admitPending(data.length);
    this.unlink(room.dropped);
    if (!room.ok || room.dropped.includes(id))
      return fail(507, "File storage is busy. Attach the file again later.", {
        code: "full",
      });
    if (!this.write(id, at * BLOB_CIPHER_CHUNK, data))
      return fail(507, "The relay could not store this file. Try again later.");
    this.db
      .prepare("UPDATE blobs SET received=received+1 WHERE id=? AND received=?")
      .run(id, at);
    return ok({ received: at + 1 });
  }
  private create(
    sender: string,
    id: string,
    total: number,
    bytes: number,
    data: Buffer,
    now: number,
  ): BlobResult {
    const pending = (
      this.db
        .prepare(
          "SELECT count(*) AS n FROM blobs WHERE sender=? AND done IS NULL",
        )
        .get(sender) as { n: number }
    ).n;
    if (pending >= this.cfg.maxPending)
      return fail(429, "Finish or cancel your other uploads first.", {
        code: "busy",
      });
    try {
      const fs = statfsSync(this.cfg.dir);
      if (fs.bavail * fs.bsize - bytes < this.cfg.diskReserve)
        return fail(507, "The relay is low on storage. Try again later.", {
          code: "full",
        });
    } catch {}
    for (const [bucket, limit] of [
      ["blob-new:" + sender, this.cfg.newPerHour],
      ["blob-up:" + sender, this.uploadLimit],
    ] as const) {
      const q = this.budget(bucket, limit, 3600000);
      if (!q.allowed)
        return {
          ...fail(429, "Hourly upload limit reached. Try again later."),
          retry: q.retry,
        };
    }
    const oldest = this.db.prepare(
      "SELECT id FROM blobs WHERE sender=? ORDER BY done IS NULL, seq LIMIT 1",
    );
    const evicted: string[] = [];
    const evict = (owner: string) => {
      const victim = oldest.get(owner) as { id: string } | undefined;
      if (!victim) throw new Full();
      this.db.prepare("DELETE FROM blobs WHERE id=?").run(victim.id);
      evicted.push(victim.id);
    };
    this.db.exec("BEGIN");
    try {
      // A sender's own oldest files make room first (finished before unfinished).
      for (;;) {
        const u = this.usage(sender);
        if (u.bytes + bytes <= this.cfg.senderBytes && u.files < this.cfg.senderFiles)
          break;
        evict(sender);
      }
      // Relay-wide, an upload only takes room in the pending pool, counted by bytes actually
      // received. Finished files make room for each other only when an upload completes (done).
      const room = this.admitPending(data.length);
      if (!room.ok) throw new Full();
      evicted.push(...room.dropped);
      this.db
        .prepare(
          "INSERT INTO blobs(id,sender,total,size,received,created,done,expires) VALUES (?,?,?,?,0,?,NULL,?)",
        )
        .run(id, sender, total, bytes, now, now + this.cfg.pendingTtl);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      if (e instanceof Full)
        return fail(507, "File storage is full. Try again later.", {
          code: "full",
        });
      throw e;
    }
    this.unlink(evicted);
    if (!this.write(id, 0, data)) {
      this.forget([id]);
      return fail(507, "The relay could not store this file. Try again later.");
    }
    this.db.prepare("UPDATE blobs SET received=1 WHERE id=?").run(id);
    return ok({ received: 1 });
  }
  /** Marks a fully uploaded file readable and starts its retention period. */
  done(sender: string, d: any, now = Date.now()): BlobResult {
    if (!this.ready) return this.unavailable();
    if (typeof d?.id !== "string" || !BLOB_ID.test(d.id))
      return fail(400, "Invalid file upload.");
    const row = this.row(d.id);
    if (!row || row.sender !== sender || row.expires <= now)
      return fail(
        404,
        "This upload expired or was removed. Attach the file again.",
        { code: "missing" },
      );
    if (row.done !== null) return ok({ expires: row.expires });
    if (row.received !== row.total)
      return fail(409, "The upload is incomplete.", {
        code: "order",
        received: row.received,
      });
    let size = -1;
    try {
      size = statSync(this.path(row.id)).size;
    } catch {}
    if (size !== row.size) {
      this.forget([row.id]);
      return fail(409, "The stored upload was damaged. Attach the file again.");
    }
    // When finished files would exceed the relay total, whoever stores the most finished bytes
    // loses their oldest finished file, so no single user can lock everyone else out.
    const evicted: string[] = [];
    const finished = () =>
      (
        this.db
          .prepare(
            "SELECT coalesce(sum(size),0) AS b FROM blobs WHERE done IS NOT NULL",
          )
          .get() as { b: number }
      ).b;
    const expires = now + this.cfg.ttl;
    this.db.exec("BEGIN");
    try {
      while (finished() + row.size > this.cfg.totalBytes) {
        const top = this.db
          .prepare(
            "SELECT sender FROM blobs WHERE done IS NOT NULL GROUP BY sender ORDER BY sum(size) DESC LIMIT 1",
          )
          .get() as { sender: string } | undefined;
        const victim =
          top &&
          (this.db
            .prepare(
              "SELECT id FROM blobs WHERE sender=? AND done IS NOT NULL ORDER BY seq LIMIT 1",
            )
            .get(top.sender) as { id: string } | undefined);
        if (!victim) throw new Full();
        this.db.prepare("DELETE FROM blobs WHERE id=?").run(victim.id);
        evicted.push(victim.id);
      }
      this.db
        .prepare("UPDATE blobs SET done=?, expires=? WHERE id=?")
        .run(now, expires, row.id);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      if (e instanceof Full)
        return fail(507, "File storage is full. Try again later.", { code: "full" });
      throw e;
    }
    this.unlink(evicted);
    return ok({ expires });
  }
  /** Returns one ciphertext chunk of a finished file. Possession of the random id is the capability. */
  get(
    reader: string,
    d: any,
    now = Date.now(),
    allowed: (owner: string) => boolean = () => true,
  ): BlobResult {
    if (!this.ready) return this.unavailable();
    if (typeof d?.id !== "string" || !BLOB_ID.test(d.id) || !index(d.index))
      return fail(400, "Invalid file request.");
    const row = this.row(d.id);
    if (!row || row.done === null || row.expires <= now || !allowed(row.sender))
      return this.gone();
    if (d.index >= row.total) return fail(400, "Invalid file request.");
    const q = this.budget(
      "blob-down:" + reader,
      Math.ceil(this.cfg.downloadBytesPerHour / BLOB_CIPHER_CHUNK),
      3600000,
    );
    if (!q.allowed)
      return {
        ...fail(429, "Hourly download limit reached. Try again later."),
        retry: q.retry,
      };
    const length =
      d.index < row.total - 1
        ? BLOB_CIPHER_CHUNK
        : row.size - (row.total - 1) * BLOB_CIPHER_CHUNK;
    const data = this.read(row.id, d.index * BLOB_CIPHER_CHUNK, length);
    if (!data) {
      this.forget([row.id]);
      return this.gone();
    }
    return { status: 200, body: {}, data };
  }
  /** Lets an uploader withdraw their own file (cancelled uploads, removed attachments). */
  remove(sender: string, d: any): BlobResult {
    if (!this.ready) return this.unavailable();
    if (typeof d?.id !== "string" || !BLOB_ID.test(d.id))
      return fail(400, "Invalid file request.");
    const row = this.row(d.id);
    if (!row || row.sender !== sender) return fail(404, "File not found.");
    this.forget([row.id]);
    return ok();
  }
}
/**
 * blob-put sends its ciphertext chunk beside the signed request so the relay hashes ~1.4 MB
 * with SHA-256 instead of ML-DSA's SHAKE; the signed data carries the chunk's SHA-256 digest.
 */
export function detachChunk(action: string, body: unknown) {
  if (action !== "blob-put" || !body || typeof body !== "object" || Array.isArray(body))
    return { body: body as RequestBody, chunk: undefined as unknown };
  const { chunk, ...rest } = body as Record<string, unknown>;
  return { body: rest as RequestBody, chunk };
}
export function blobRoute(
  store: BlobStore,
  db: DatabaseSync,
  b: RequestBody,
  chunk: unknown,
  res: Response,
) {
  const now = Date.now();
  const r =
    b.action === "blob-put"
      ? store.put(b.id, b.data, chunk, now)
      : b.action === "blob-done"
        ? store.done(b.id, b.data, now)
        : b.action === "blob-get"
          ? store.get(
              b.id,
              b.data,
              now,
              // A sender who blocked you also stops serving you their files.
              (owner) =>
                owner === b.id ||
                !db
                  .prepare("SELECT 1 FROM blocks WHERE owner=? AND sender=?")
                  .get(owner, b.id),
            )
          : store.remove(b.id, b.data);
  if (r.retry) res.setHeader("Retry-After", String(r.retry));
  if (r.data)
    return res
      .status(200)
      .set({
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment",
      })
      .send(r.data);
  return res.status(r.status).json(r.body);
}
