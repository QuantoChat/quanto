import { sha256 } from "@noble/hashes/sha2.js";
import { b64, un64, bytes, canonical, request, type Identity } from "./crypto";
import { apiFetch } from "./endpoint";
import {
  BLOB_CHUNK,
  BLOB_MAX_BYTES,
  BLOB_OVERHEAD,
  blobChunks,
  blobCipherBytes,
  formatBytes,
  validBlobRef,
  type FileRef,
} from "./fileRef";

/**
 * Large attachments: each file is encrypted once with a fresh AES-256-GCM key in 1 MiB chunks.
 * Every chunk's associated data binds the blob id, its index and the chunk count, so the relay
 * cannot reorder, swap or truncate chunks. The key, chunk count and plaintext SHA-256 travel
 * only inside the end-to-end encrypted message (Content.file.blob).
 */
export class FileError extends Error {
  constructor(
    message: string,
    readonly code = "",
  ) {
    super(message);
    this.name = "FileError";
  }
}
const TAMPERED =
  "This file failed its integrity check. It may be damaged or altered; it was not opened.";
const hex = (a: Uint8Array) =>
  Array.from(a, (n) => n.toString(16).padStart(2, "0")).join("");
export const chunkAad = (id: string, index: number, total: number) =>
  new Uint8Array(
    bytes(canonical({ domain: "quanto.blob.chunk.v1", id, index, total })),
  );
export const importFileKey = (raw: Uint8Array) =>
  crypto.subtle.importKey("raw", new Uint8Array(raw), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
/** Returns nonce (12 bytes) || AES-GCM ciphertext and tag. */
export async function sealChunk(
  key: CryptoKey,
  id: string,
  index: number,
  total: number,
  plain: Uint8Array,
) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: chunkAad(id, index, total) },
      key,
      new Uint8Array(plain),
    ),
  );
  const out = new Uint8Array(12 + cipher.length);
  out.set(nonce);
  out.set(cipher, 12);
  return out;
}
export async function openChunk(
  key: CryptoKey,
  id: string,
  index: number,
  total: number,
  sealed: Uint8Array,
) {
  if (sealed.length < BLOB_OVERHEAD) throw new FileError(TAMPERED, "tampered");
  const copy = new Uint8Array(sealed);
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: copy.subarray(0, 12),
          additionalData: chunkAad(id, index, total),
        },
        key,
        copy.subarray(12),
      ),
    );
  } catch {
    throw new FileError(TAMPERED, "tampered");
  }
}
const MEDIA: Record<string, "image" | "video" | "audio"> = {
  "image/jpeg": "image",
  "image/png": "image",
  "image/webp": "image",
  "image/gif": "image",
  "video/mp4": "video",
  "video/webm": "video",
  "video/ogg": "video",
  "video/quicktime": "video",
  "audio/mpeg": "audio",
  "audio/mp4": "audio",
  "audio/x-m4a": "audio",
  "audio/aac": "audio",
  "audio/ogg": "audio",
  "audio/webm": "audio",
  "audio/wav": "audio",
  "audio/x-wav": "audio",
  "audio/flac": "audio",
};
export const mediaKind = (type: string) => MEDIA[type] ?? null;
/** Only known media types keep their MIME type; anything else is opaque bytes for download. */
export const safeType = (type: string) =>
  mediaKind(type) ? type : "application/octet-stream";

export type TransferOptions = {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** Relay origin; empty means same-origin /api (the web app). */
  origin?: string;
};
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
const timed = (signal?: AbortSignal) => {
  const t = AbortSignal.timeout(60000);
  return signal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([signal, t])
    : signal || t;
};
/** Signed relay call with bounded retries for network errors, 429 and transient 5xx. */
async function call(
  identity: Identity,
  action: string,
  data: unknown,
  opts: TransferOptions,
  extra?: Record<string, string>,
  binary = false,
): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    opts.signal?.throwIfAborted();
    const signed = request(identity, action, data);
    let res: Response, payload: any;
    try {
      res = await apiFetch(
        action,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(extra ? { ...signed, ...extra } : signed),
          signal: timed(opts.signal),
        },
        opts.origin || undefined,
      );
      payload = res.ok
        ? binary
          ? new Uint8Array(await res.arrayBuffer())
          : await res.json()
        : await res.json().catch(() => ({}));
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      if (attempt >= 3)
        throw new FileError(
          "Lost the connection to the relay. Check your network and try again.",
          "network",
        );
      await sleep(1000 * 2 ** attempt, opts.signal);
      continue;
    }
    if (res.ok) return payload;
    const wait = Number(res.headers.get("Retry-After")) || 2 ** attempt;
    if (
      (res.status === 429 || [500, 502, 503, 504].includes(res.status)) &&
      attempt < 3 &&
      wait <= 30
    ) {
      await sleep(wait * 1000, opts.signal);
      continue;
    }
    throw new FileError(
      payload?.error || "The relay refused the file transfer.",
      payload?.code || String(res.status),
    );
  }
}
/** Encrypts and uploads a file; resolves to the reference to put in Content.file. */
export async function uploadFile(
  identity: Identity,
  file: Blob,
  meta: { name: string; type: string },
  opts: TransferOptions = {},
): Promise<FileRef> {
  const size = file.size;
  if (size > BLOB_MAX_BYTES)
    throw new FileError(
      "Files can be up to " + formatBytes(BLOB_MAX_BYTES) + ".",
      "too-large",
    );
  const id = hex(crypto.getRandomValues(new Uint8Array(16))),
    raw = crypto.getRandomValues(new Uint8Array(32));
  const key = await importFileKey(raw),
    total = blobChunks(size),
    cipherBytes = blobCipherBytes(size),
    digest = sha256.create();
  // Prepared strictly in order, so the whole-file hash sees chunks in sequence.
  const prepare = async (index: number) => {
    const plain = new Uint8Array(
      await file
        .slice(index * BLOB_CHUNK, Math.min(size, (index + 1) * BLOB_CHUNK))
        .arrayBuffer(),
    );
    digest.update(plain);
    const sealed = await sealChunk(key, id, index, total, plain);
    const chunkDigest = hex(
      new Uint8Array(await crypto.subtle.digest("SHA-256", sealed)),
    );
    return {
      data: { id, index, total, bytes: cipherBytes, digest: chunkDigest },
      chunk: b64(sealed),
      length: plain.length,
    };
  };
  try {
    let next: ReturnType<typeof prepare> | undefined = prepare(0),
      done = 0;
    for (let index = 0; index < total; index++) {
      const part = await next!;
      // Encrypt the next chunk while this one is in flight.
      next = index + 1 < total ? prepare(index + 1) : undefined;
      next?.catch(() => {});
      await call(identity, "blob-put", part.data, opts, { chunk: part.chunk });
      done += part.length;
      opts.onProgress?.(done, size);
    }
    await call(identity, "blob-done", { id }, opts);
    return {
      name: meta.name,
      type: meta.type,
      size,
      blob: { id, key: b64(raw), chunks: total, sha256: hex(digest.digest()) },
    };
  } catch (e) {
    // Free the sender's quota; an unfinished upload would otherwise linger for an hour.
    void call(identity, "blob-delete", { id }, { origin: opts.origin }).catch(
      () => {},
    );
    throw e;
  } finally {
    raw.fill(0);
  }
}
/** Downloads, decrypts and verifies a blob attachment. Three chunks are fetched at a time. */
export async function downloadFile(
  identity: Identity,
  file: FileRef,
  opts: TransferOptions = {},
): Promise<Blob> {
  const ref = file.blob;
  if (!validBlobRef(ref, file.size))
    throw new FileError("This attachment reference is invalid.", "invalid");
  const raw = un64(ref.key),
    key = await importFileKey(raw);
  raw.fill(0);
  const total = ref.chunks,
    inner = new AbortController(),
    signal =
      opts.signal && typeof AbortSignal.any === "function"
        ? AbortSignal.any([opts.signal, inner.signal])
        : opts.signal || inner.signal;
  const inflight: (Promise<Uint8Array> | undefined)[] = [];
  const start = (index: number) => {
    const p = call(
      identity,
      "blob-get",
      { id: ref.id, index },
      { ...opts, signal },
      undefined,
      true,
    ).then((sealed: Uint8Array) => openChunk(key, ref.id, index, total, sealed));
    p.catch(() => {});
    inflight[index] = p;
  };
  for (let i = 0; i < Math.min(3, total); i++) start(i);
  const parts: Uint8Array<ArrayBuffer>[] = [],
    digest = sha256.create();
  let done = 0;
  try {
    for (let index = 0; index < total; index++) {
      const plain = new Uint8Array(await inflight[index]!);
      inflight[index] = undefined;
      if (index + 3 < total) start(index + 3);
      const expected =
        index < total - 1 ? BLOB_CHUNK : file.size - (total - 1) * BLOB_CHUNK;
      if (plain.length !== expected) throw new FileError(TAMPERED, "tampered");
      digest.update(plain);
      parts.push(plain);
      done += plain.length;
      opts.onProgress?.(done, file.size);
    }
  } finally {
    inner.abort();
  }
  if (hex(digest.digest()) !== ref.sha256)
    throw new FileError(TAMPERED, "tampered");
  return new Blob(parts, { type: safeType(file.type) });
}
export function describeFileError(e: unknown) {
  const err = e as Error;
  if (err?.name === "TimeoutError")
    return "The relay took too long to respond. Try again.";
  return err?.message || "File transfer failed.";
}

/**
 * Cache key for a decrypted file: the relay id plus the message's own key and digest, so a
 * message that reuses another file's id never gets that file's (already checked) contents.
 */
export const cacheKey = (b: { id: string; key: string; sha256: string }) =>
  b.id + "|" + b.key + "|" + b.sha256;
/** Decrypted files kept in memory for this unlocked session, so re-renders do not refetch. */
const cache = new Map<string, Blob>();
let cachedBytes = 0;
const CACHE_BYTES = 160 * 1048576;
export function rememberFile(id: string, blob: Blob) {
  if (blob.size > CACHE_BYTES) return;
  const old = cache.get(id);
  if (old) {
    cache.delete(id);
    cachedBytes -= old.size;
  }
  cache.set(id, blob);
  cachedBytes += blob.size;
  for (const [k, v] of cache) {
    if (cachedBytes <= CACHE_BYTES) break;
    cache.delete(k);
    cachedBytes -= v.size;
  }
}
export function recallFile(id: string) {
  const b = cache.get(id);
  if (b) {
    cache.delete(id);
    cache.set(id, b);
  }
  return b;
}
let session: Identity | undefined;
/** Identity used to sign file downloads. Switching or locking drops decrypted files. */
export function setFileIdentity(i?: Identity) {
  if (i?.card.id !== session?.card.id) {
    cache.clear();
    cachedBytes = 0;
  }
  session = i;
}
export const fileIdentity = () => session;
