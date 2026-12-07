import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  b64,
  createIdentity,
  decryptMessage,
  encryptMessage,
  request,
  validateContent,
  type Content,
  type Identity,
} from "../src/crypto.ts";
import {
  downloadFile,
  importFileKey,
  openChunk,
  sealChunk,
  uploadFile,
} from "../src/blobs.ts";
import {
  BLOB_CHUNK,
  BLOB_CIPHER_CHUNK,
  BLOB_OVERHEAD,
  blobChunks,
  blobCipherBytes,
  validBlobRef,
  type FileRef,
} from "../src/fileRef.ts";
import { BlobStore, blobConfig, type BlobConfig } from "../server/blobs.ts";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const ID = (c: string) => c.repeat(32);
const root = mkdtempSync(join(tmpdir(), "quanto-blobs-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

test("chunk encryption binds blob id, index and chunk count", async () => {
  const key = await importFileKey(randomBytes(32)),
    id = ID("a"),
    plain = randomBytes(1000);
  const sealed = await sealChunk(key, id, 1, 3, plain);
  assert.equal(sealed.length, plain.length + BLOB_OVERHEAD);
  assert.deepEqual(Buffer.from(await openChunk(key, id, 1, 3, sealed)), plain);
  const flipped = sealed.slice();
  flipped[40] ^= 1;
  await assert.rejects(openChunk(key, id, 1, 3, flipped), /integrity/, "tamper");
  await assert.rejects(openChunk(key, id, 0, 3, sealed), /integrity/, "reorder");
  await assert.rejects(openChunk(key, id, 1, 2, sealed), /integrity/, "truncate");
  await assert.rejects(openChunk(key, ID("b"), 1, 3, sealed), /integrity/, "swap");
  await assert.rejects(
    openChunk(await importFileKey(randomBytes(32)), id, 1, 3, sealed),
    /integrity/,
  );
  await assert.rejects(openChunk(key, id, 1, 3, sealed.subarray(0, 20)), /integrity/);
  // Fresh nonce per chunk: identical plaintext never produces identical ciphertext.
  assert.notDeepEqual(await sealChunk(key, id, 1, 3, plain), sealed);
});

test("blob references travel inside end-to-end content and are strictly validated", async () => {
  const size = 2 * BLOB_CHUNK + 5;
  const ref = { id: ID("c"), key: b64(randomBytes(32)), chunks: 3, sha256: "d".repeat(64) };
  const file: FileRef = { name: "film.mp4", type: "video/mp4", size, blob: ref };
  validateContent({ text: "", file });
  const a = createIdentity("Alice files"),
    b = createIdentity("Bob files");
  const e = await encryptMessage(a, b.card, { text: "hi", file });
  assert.deepEqual((await decryptMessage(b, a.card, e)).file, file);
  assert(!JSON.stringify(e).includes(ref.key), "file key is never visible to the relay");
  const bad = [
    { ...ref, id: "../../../../etc/passwd" },
    { ...ref, id: "C".repeat(32) },
    { ...ref, id: ID("c") + "/" },
    { ...ref, chunks: 2 },
    { ...ref, chunks: 4 },
    { ...ref, key: "short" },
    { ...ref, sha256: "x" },
    { ...ref, extra: 1 },
  ];
  for (const blob of bad)
    assert.throws(
      () => validateContent({ text: "", file: { ...file, blob: blob as any } }),
      /Invalid attachment/,
    );
  assert.throws(() => validateContent({ text: "", file: { ...file, data: "" } }));
  const huge = 100 * 1024 * 1024 + 1;
  assert(!validBlobRef({ ...ref, chunks: blobChunks(huge) }, huge));
  // Inline attachments keep working and keep their 256 KB cap.
  validateContent({
    text: "",
    file: { name: "a", type: "text/plain", size: 3, data: b64(new Uint8Array([1, 2, 3])) },
  });
  assert.throws(() =>
    validateContent({
      text: "",
      file: { name: "a", type: "x", size: 262145, data: b64(new Uint8Array(262145)) },
    }),
  );
});

/** Random ciphertext-shaped chunks: the store never decrypts, it only checks shape and digest. */
function shaped(plainSize: number) {
  const total = blobChunks(plainSize),
    bytes = blobCipherBytes(plainSize);
  const parts = Array.from({ length: total }, (_, i) =>
    randomBytes(i < total - 1 ? BLOB_CIPHER_CHUNK : bytes - (total - 1) * BLOB_CIPHER_CHUNK),
  );
  return { total, bytes, parts };
}
type Shaped = ReturnType<typeof shaped>;
const put = (s: BlobStore, who: string, id: string, f: Shaped, i: number, now?: number) =>
  s.put(
    who,
    { id, index: i, total: f.total, bytes: f.bytes, digest: sha(f.parts[i]) },
    f.parts[i].toString("base64"),
    now,
  );
function store(name: string, over: Partial<BlobConfig> = {}, budget?: any) {
  const cfg: BlobConfig = {
    ...blobConfig({}),
    dir: join(root, name),
    maxFile: 3 * BLOB_CHUNK,
    diskReserve: 0,
    ...over,
  };
  const db = new DatabaseSync(":memory:");
  return { s: new BlobStore(db, cfg, budget), db, cfg };
}
function upload(s: BlobStore, who: string, id: string, size: number, now = Date.now()) {
  const f = shaped(size);
  for (let i = 0; i < f.total; i++) assert.equal(put(s, who, id, f, i, now).status, 200);
  assert.equal(s.done(who, { id }, now).status, 200);
  return f;
}
const A = "a".repeat(64),
  B = "b".repeat(64),
  C = "c".repeat(64);

test("blob store: ordered upload, retries, reads and ownership", () => {
  const { s, cfg } = store("basic");
  const id = ID("1"),
    f = shaped(2 * BLOB_CHUNK + 999);
  assert.equal(put(s, A, id, f, 0).status, 200);
  assert.equal(put(s, A, id, f, 0).status, 200, "identical retry is accepted");
  const other = shaped(2 * BLOB_CHUNK + 999);
  assert.equal(
    s.put(A, { id, index: 0, total: f.total, bytes: f.bytes, digest: sha(other.parts[0]) }, other.parts[0].toString("base64")).status,
    409,
    "a retry cannot replace stored bytes",
  );
  const skipped = put(s, A, id, f, 2);
  assert.equal(skipped.status, 409);
  assert.equal(skipped.body.received, 1);
  assert.equal(put(s, B, id, f, 1).status, 409, "only the uploader can append");
  assert.equal(s.done(A, { id }).status, 409, "incomplete upload cannot finish");
  assert.equal(s.get(B, { id, index: 0 }).status, 404, "unfinished uploads are not readable");
  assert.equal(put(s, A, id, f, 1).status, 200);
  assert.equal(put(s, A, id, f, 2).status, 200);
  assert.equal(s.done(B, { id }).status, 404);
  assert.equal(s.done(A, { id }).status, 200);
  assert.equal(s.done(A, { id }).status, 200, "done is idempotent");
  for (let i = 0; i < f.total; i++) {
    const r = s.get(B, { id, index: i });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data, f.parts[i]);
  }
  assert.equal(s.get(B, { id, index: 3 }).status, 400);
  assert.equal(s.get(B, { id: ID("2"), index: 0 }).body.code, "expired");
  assert.deepEqual(readFileSync(join(cfg.dir, id)), Buffer.concat(f.parts));
  assert.equal(s.remove(B, { id }).status, 404, "others cannot delete");
  assert.equal(s.remove(A, { id }).status, 200);
  assert.equal(s.get(B, { id, index: 0 }).status, 404);
  assert(!existsSync(join(cfg.dir, id)));
});

test("blob store: size limits and malformed chunks", () => {
  const { s } = store("limits");
  const big = shaped(3 * BLOB_CHUNK + 1);
  const r = put(s, A, ID("3"), big, 0);
  assert.equal(r.status, 413);
  assert.match(String(r.body.error), /3\.0 MB/);
  const f = shaped(BLOB_CHUNK + 10),
    id = ID("4");
  const base = { id, index: 0, total: f.total, bytes: f.bytes, digest: sha(f.parts[0]) };
  const chunk = f.parts[0].toString("base64");
  assert.equal(s.put(A, { ...base, digest: sha(f.parts[1]) }, chunk).status, 400, "digest");
  assert.equal(s.put(A, base, chunk.slice(4)).status, 400, "short chunk");
  assert.equal(s.put(A, base, chunk.slice(0, -4) + "!!!=").status, 400, "alphabet");
  assert.equal(s.put(A, { ...base, bytes: f.bytes + BLOB_CHUNK }, chunk).status, 400, "count");
  assert.equal(s.put(A, { ...base, total: 1 }, chunk).status, 400);
  assert.equal(s.put(A, { ...base, index: -1 }, chunk).status, 400);
  assert.equal(s.put(A, { ...base, index: 2 }, chunk).status, 400);
  assert.equal(s.put(A, { ...base, index: 0.5 }, chunk).status, 400);
  assert.equal(s.put(A, base, undefined).status, 400);
  assert.equal(s.put(A, null, chunk).status, 400);
  assert.equal(s.put(A, base, chunk).status, 200);
});

test("blob store: ids are path-safe and symlinks are never followed", () => {
  const { s, cfg } = store("paths");
  const outside = join(root, "outside.txt");
  writeFileSync(outside, "keep");
  const f = shaped(10);
  for (const id of ["../outside.txt", "../../etc/passwd", ID("A"), "a".repeat(31), ID("a") + "/", "a".repeat(31) + ".", "", 7]) {
    const body = { id, index: 0, total: 1, bytes: f.bytes, digest: sha(f.parts[0]) };
    assert.equal(s.put(A, body, f.parts[0].toString("base64")).status, 400, String(id));
    assert.equal(s.get(A, { id, index: 0 }).status, 400);
    assert.equal(s.done(A, { id }).status, 400);
    assert.equal(s.remove(A, { id }).status, 400);
    assert.throws(() => s.path(id as string));
  }
  const trap = ID("e");
  symlinkSync(outside, join(cfg.dir, trap));
  assert.equal(put(s, A, trap, f, 0).status, 507);
  assert.equal(readFileSync(outside, "utf8"), "keep");
  assert(!existsSync(join(cfg.dir, trap)), "the planted link is removed");
  assert.deepEqual(readdirSync(cfg.dir), []);
});

test("blob store: per-sender quota evicts the sender's own oldest files", () => {
  const { s, cfg } = store("sender", { senderBytes: 3 * BLOB_CIPHER_CHUNK, maxFile: BLOB_CHUNK });
  const ids = [ID("5"), ID("6"), ID("7"), ID("8")];
  for (const id of ids.slice(0, 3)) upload(s, A, id, BLOB_CHUNK);
  upload(s, B, ID("9"), BLOB_CHUNK);
  upload(s, A, ids[3], BLOB_CHUNK);
  assert.equal(s.get(C, { id: ids[0], index: 0 }).status, 404);
  assert(!existsSync(join(cfg.dir, ids[0])));
  for (const id of [...ids.slice(1), ID("9")])
    assert.equal(s.get(C, { id, index: 0 }).status, 200);
  assert.equal(s.usage(A).bytes, 3 * BLOB_CIPHER_CHUNK);
  // File-count cap behaves the same way.
  const counted = store("count", { senderFiles: 2 }).s;
  upload(counted, A, ID("1"), 10);
  upload(counted, A, ID("2"), 10);
  upload(counted, A, ID("3"), 10);
  assert.equal(counted.get(B, { id: ID("1"), index: 0 }).status, 404);
  assert.equal(counted.usage(A).files, 2);
});

test("blob store: a full relay evicts from the largest sender, not the newcomer", () => {
  const { s } = store("global", {
    senderBytes: 3 * BLOB_CIPHER_CHUNK,
    totalBytes: 5 * BLOB_CIPHER_CHUNK,
    maxFile: 2 * BLOB_CHUNK,
  });
  upload(s, A, ID("1"), BLOB_CHUNK);
  upload(s, A, ID("2"), BLOB_CHUNK);
  upload(s, A, ID("3"), BLOB_CHUNK);
  upload(s, B, ID("4"), BLOB_CHUNK);
  upload(s, C, ID("5"), 2 * BLOB_CHUNK);
  assert.equal(s.get(B, { id: ID("1"), index: 0 }).status, 404, "largest sender's oldest");
  for (const id of [ID("2"), ID("3"), ID("4"), ID("5")])
    assert.equal(s.get(B, { id, index: 0 }).status, 200);
  assert(s.usage().bytes <= 5 * BLOB_CIPHER_CHUNK);
});

test("blob store: expiry, abandoned uploads and pending caps", () => {
  const { s, cfg } = store("expiry", { maxPending: 2 });
  const t0 = Date.now();
  upload(s, A, ID("1"), 100, t0);
  assert.equal(s.get(B, { id: ID("1"), index: 0 }, t0 + cfg.ttl - 1).status, 200);
  assert.equal(s.get(B, { id: ID("1"), index: 0 }, t0 + cfg.ttl + 1).body.code, "expired");
  s.sweep(t0 + cfg.ttl + 1);
  assert(!existsSync(join(cfg.dir, ID("1"))));
  const f = shaped(BLOB_CHUNK + 1);
  assert.equal(put(s, A, ID("2"), f, 0, t0).status, 200);
  assert.equal(put(s, A, ID("3"), f, 0, t0).status, 200);
  const busy = put(s, A, ID("4"), f, 0, t0);
  assert.equal(busy.status, 429);
  assert.equal(busy.body.code, "busy");
  assert.equal(put(s, B, ID("4"), f, 0, t0).status, 200, "other senders are unaffected");
  s.sweep(t0 + cfg.pendingTtl + 1);
  assert(!existsSync(join(cfg.dir, ID("2"))), "abandoned upload purged");
  assert.equal(put(s, A, ID("2"), f, 1, t0 + cfg.pendingTtl + 2).body.code, "missing");
});

test("blob store: rate budgets, disk reserve and unavailable storage", () => {
  const seen: string[] = [];
  const deny = (prefix: string) => (bucket: string) => {
    seen.push(bucket);
    return { allowed: !bucket.startsWith(prefix), retry: 42 };
  };
  const up = store("budget-up", {}, deny("blob-up:")).s;
  const r = put(up, A, ID("1"), shaped(10), 0);
  assert.equal(r.status, 429);
  assert.equal(r.retry, 42);
  const down = store("budget-down", {}, deny("blob-down:")).s;
  upload(down, A, ID("1"), 10);
  assert.equal(down.get(B, { id: ID("1"), index: 0 }).status, 429);
  assert(seen.includes("blob-down:" + B));
  const full = store("reserve", { diskReserve: Number.MAX_SAFE_INTEGER }).s;
  assert.equal(put(full, A, ID("1"), shaped(10), 0).body.code, "full");
  const blocker = join(root, "not-a-dir");
  writeFileSync(blocker, "");
  const broken = store("x", { dir: join(blocker, "blobs") }).s;
  assert.equal(broken.ready, false);
  assert.equal(put(broken, A, ID("1"), shaped(10), 0).status, 503);
  assert.equal(broken.get(A, { id: ID("1"), index: 0 }).status, 503);
});

test("blob store: startup sweep removes stray files and rows without files", () => {
  const { s, db, cfg } = store("orphans");
  upload(s, A, ID("1"), 10);
  upload(s, A, ID("2"), 10);
  rmSync(join(cfg.dir, ID("2")));
  writeFileSync(join(cfg.dir, ID("3")), "stray");
  utimesSync(join(cfg.dir, ID("3")), new Date(0), new Date(0));
  writeFileSync(join(cfg.dir, "README"), "not ours");
  new BlobStore(db, cfg);
  assert.deepEqual(readdirSync(cfg.dir).sort(), [ID("1"), "README"]);
  assert.equal(s.get(B, { id: ID("2"), index: 0 }).status, 404);
  assert.equal(s.get(B, { id: ID("1"), index: 0 }).status, 200);
});

test("relay: encrypted file transfer between accounts", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quanto-blob-relay-")),
    blobs = join(dir, "blobs");
  let origin = "";
  const proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: {
      ...process.env,
      PORT: "0",
      QUANTO_NEW_IDS_PER_IP_HOUR: "100000",
      QUANTO_DB: join(dir, "db.sqlite"),
      QUANTO_BLOBS: blobs,
      QUANTO_BLOB_MAX_BYTES: String(3 * BLOB_CHUNK),
      QUANTO_BLOB_DISK_RESERVE_BYTES: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d));
  proc.stdout.on("data", (d) => {
    const match = d.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
    if (match) origin = match[0];
  });
  try {
    for (let n = 0; !origin && n < 200; n++) await new Promise((r) => setTimeout(r, 50));
    assert(origin, stderr);
    const raw = async (action: string, body: unknown) => {
      const r = await fetch(origin + "/api/" + action, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: r.status, type: r.headers.get("content-type") || "", buf: Buffer.from(await r.arrayBuffer()) };
    };
    const post = (i: Identity, action: string, data: unknown) => raw(action, request(i, action, data));
    const alice = createIdentity("Alice blobs"),
      bob = createIdentity("Bob blobs"),
      eve = createIdentity("Eve blobs");
    for (const i of [alice, bob, eve])
      assert.equal((await post(i, "register", { card: i.card })).status, 200);
    const plain = randomBytes(2 * BLOB_CHUNK + 123457);
    const progress: number[] = [];
    const ref = await uploadFile(
      alice,
      new Blob([plain]),
      { name: "clip.mp4", type: "video/mp4" },
      { origin, onProgress: (d) => progress.push(d) },
    );
    const id = ref.blob!.id;
    await t.test("upload produces a valid reference and stores only ciphertext", async () => {
      assert.deepEqual(progress, [BLOB_CHUNK, 2 * BLOB_CHUNK, plain.length]);
      assert(validBlobRef(ref.blob, ref.size));
      assert.equal(ref.blob!.sha256, sha(plain));
      const stored = readFileSync(join(blobs, id));
      assert.equal(stored.length, blobCipherBytes(plain.length));
      assert.equal(stored.indexOf(plain.subarray(5000, 5064)), -1);
    });
    await t.test("the recipient decrypts the reference from a message and downloads", async () => {
      const content: Content = { text: "", file: ref };
      const e = await encryptMessage(alice, bob.card, content);
      const got = (await decryptMessage(bob, alice.card, e)).file!;
      const blob = await downloadFile(bob, got, { origin });
      assert.equal(blob.type, "video/mp4");
      assert.deepEqual(Buffer.from(await blob.arrayBuffer()), plain);
      const r = await post(bob, "blob-get", { id, index: 2 });
      assert.equal(r.status, 200);
      assert.match(r.type, /application\/octet-stream/);
    });
    await t.test("relay requests must be signed by a registered identity", async () => {
      assert.equal((await raw("blob-get", { id: alice.card.id, action: "blob-get", data: { id, index: 0 } })).status, 401);
      const forged = { ...request(eve, "blob-get", { id, index: 0 }), id: alice.card.id };
      assert.equal((await raw("blob-get", forged)).status, 401);
      const stranger = createIdentity("Unregistered");
      assert.equal((await post(stranger, "blob-get", { id, index: 0 })).status, 401);
      // The detached chunk is only accepted on blob-put; anywhere else it breaks authentication.
      assert.equal((await raw("sync", { ...request(bob, "sync", { after: 0 }), chunk: "AAAA" })).status, 401);
      // The chunk must match the digest the uploader signed.
      const body = { ...request(alice, "blob-put", { id: ID("f"), index: 0, total: 1, bytes: 30, digest: sha(Buffer.alloc(30)) }), chunk: Buffer.alloc(30, 1).toString("base64") };
      assert.equal((await raw("blob-put", body)).status, 400);
      for (const bad of ["../../etc/passwd", "../db.sqlite", ID("A")])
        assert.equal((await post(bob, "blob-get", { id: bad, index: 0 })).status, 400);
      assert.equal((await post(bob, "blob-get", { id: ID("0"), index: 0 })).status, 404);
    });
    await t.test("tampering is detected after download", async () => {
      await assert.rejects(downloadFile(bob, { ...ref, blob: { ...ref.blob!, sha256: "0".repeat(64) } }, { origin }), /integrity/);
      const path = join(blobs, id),
        stored = readFileSync(path);
      stored[BLOB_CIPHER_CHUNK + 100] ^= 1;
      writeFileSync(path, stored);
      await assert.rejects(downloadFile(bob, ref, { origin }), /integrity/);
      stored[BLOB_CIPHER_CHUNK + 100] ^= 1;
      writeFileSync(path, stored);
      assert.equal((await downloadFile(bob, ref, { origin })).size, plain.length);
    });
    await t.test("the relay's file size limit is enforced", async () => {
      await assert.rejects(
        uploadFile(alice, new Blob([randomBytes(3 * BLOB_CHUNK + 1)]), { name: "big", type: "" }, { origin }),
        /up to 3\.0 MB/,
      );
    });
    await t.test("cancelled uploads are withdrawn", async () => {
      const ctrl = new AbortController();
      await assert.rejects(
        uploadFile(alice, new Blob([randomBytes(2 * BLOB_CHUNK)]), { name: "c", type: "" }, {
          origin,
          signal: ctrl.signal,
          onProgress: () => ctrl.abort(),
        }),
      );
      let left = [id];
      for (let n = 0; n < 50; n++) {
        left = readdirSync(blobs);
        if (left.length === 1) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.deepEqual(left, [id]);
    });
    await t.test("a sender who blocks you stops serving you their files", async () => {
      assert.equal((await post(eve, "blob-get", { id, index: 0 })).status, 200, "possession of the id is the capability");
      assert.equal((await post(alice, "block", { sender: eve.card.id, blocked: true })).status, 200);
      assert.equal((await post(eve, "blob-get", { id, index: 0 })).status, 404);
      assert.equal((await post(bob, "blob-get", { id, index: 0 })).status, 200);
    });
    await t.test("the uploader can delete; recipients then see an expiry message", async () => {
      assert.equal((await post(bob, "blob-delete", { id })).status, 404);
      assert.equal((await post(alice, "blob-delete", { id })).status, 200);
      await assert.rejects(downloadFile(bob, ref, { origin }), /no longer on the relay/);
      assert.deepEqual(readdirSync(blobs), []);
    });
  } finally {
    await new Promise<void>((r) => {
      if (proc.exitCode !== null) return r();
      proc.once("exit", () => r());
      proc.kill("SIGTERM");
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
