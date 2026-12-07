/**
 * Attachment limits and blob-reference validation shared by the client and the relay.
 * Kept dependency-free so src/crypto.ts and server code can both import it.
 */
/** Plaintext bytes per encrypted chunk. */
export const BLOB_CHUNK = 1 << 20;
/** Each stored chunk is a 12-byte AES-GCM nonce, the ciphertext and a 16-byte tag. */
export const BLOB_OVERHEAD = 12 + 16;
export const BLOB_CIPHER_CHUNK = BLOB_CHUNK + BLOB_OVERHEAD;
/** Protocol ceiling for one file. A relay may enforce less (QUANTO_BLOB_MAX_BYTES). */
export const BLOB_MAX_BYTES = 100 * 1024 * 1024;
/** Files up to this size may still travel inline inside the encrypted message. */
export const INLINE_MAX_BYTES = 262144;
export const BLOB_ID = /^[a-f0-9]{32}$/;
export type BlobRef = {
  /** Random 128-bit relay locator (hex). */
  id: string;
  /** AES-256-GCM file key (base64). Travels only inside end-to-end encrypted messages. */
  key: string;
  chunks: number;
  /** SHA-256 of the whole plaintext (hex). */
  sha256: string;
};
export type FileRef = {
  name: string;
  type: string;
  size: number;
  /** Inline base64 bytes (older and small attachments). */
  data?: string;
  /** Encrypted relay blob (large attachments). */
  blob?: BlobRef;
};
export const blobChunks = (size: number) =>
  Math.max(1, Math.ceil(size / BLOB_CHUNK));
/** Ciphertext bytes the relay stores for a plaintext of `size` bytes. */
export const blobCipherBytes = (size: number) =>
  size + blobChunks(size) * BLOB_OVERHEAD;
export function validBlobRef(b: unknown, size: number): b is BlobRef {
  const r = b as BlobRef;
  return (
    !!r &&
    typeof r === "object" &&
    !Array.isArray(r) &&
    Object.keys(r).length === 4 &&
    typeof r.id === "string" &&
    BLOB_ID.test(r.id) &&
    typeof r.key === "string" &&
    /^[A-Za-z0-9+/]{43}=$/.test(r.key) &&
    typeof r.sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(r.sha256) &&
    Number.isSafeInteger(size) &&
    size >= 0 &&
    size <= BLOB_MAX_BYTES &&
    r.chunks === blobChunks(size)
  );
}
export function formatBytes(n: number) {
  if (n < 1024) return n + " B";
  if (n < 1048576) return Math.max(1, Math.round(n / 1024)) + " KB";
  const mb = n / 1048576;
  return (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + " MB";
}
