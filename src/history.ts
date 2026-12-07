import { validateContent, type Content, type Envelope } from "./crypto";

/**
 * This device's copy of chat history, so opening the app shows chats at once and only
 * new messages are fetched. Stored in IndexedDB, encrypted with the account's vault key
 * (AES-GCM, separate associated data), so it is unreadable without the password.
 */
export type Item = { envelope: Envelope; content: Content; pending?: boolean };
export type Raw = { seq: number; envelope: Envelope };
export type History = { cursor: number; items: Item[]; raw: Raw[] };

const DB = "quanto-history",
  STORE = "h",
  MAX_ITEMS = 3000,
  MAX_CHARS = 24_000_000;
const enc = new TextEncoder(),
  dec = new TextDecoder();
const aad = (owner: string, scope: string) =>
  enc.encode("quanto.history.v1|" + owner + "|" + scope);

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx<T>(
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}
/** Only what the app reads; the heavy ciphertext fields are not kept. */
const slim = (e: Envelope) =>
  ({ v: e.v, id: e.id, from: e.from, to: e.to, time: e.time }) as Envelope;
const idOK = (x: unknown) => typeof x === "string" && x.length <= 128;

export async function loadHistory(
  key: CryptoKey,
  owner: string,
  scope: string,
): Promise<History | null> {
  try {
    const rec = (await tx("readonly", (s) => s.get(owner + "|" + scope))) as
      | { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }
      | undefined;
    if (!rec) return null;
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: rec.iv, additionalData: aad(owner, scope) },
      key,
      rec.data,
    );
    const h = JSON.parse(dec.decode(plain)) as History;
    if (!Number.isSafeInteger(h.cursor) || h.cursor < 0) return null;
    const items: Item[] = [];
    for (const m of Array.isArray(h.items) ? h.items : []) {
      try {
        const e = m.envelope;
        if (
          !idOK(e?.id) ||
          !idOK(e?.from) ||
          !idOK(e?.to) ||
          !Number.isFinite(e?.time)
        )
          continue;
        validateContent(m.content);
        items.push({ envelope: slim(e), content: m.content });
      } catch {}
    }
    const raw = (Array.isArray(h.raw) ? h.raw : []).filter(
      (r) =>
        Number.isSafeInteger(r?.seq) &&
        !!r.envelope &&
        typeof r.envelope === "object",
    );
    return { cursor: h.cursor, items, raw: raw.slice(-300) };
  } catch {
    return null;
  }
}

export async function saveHistory(
  key: CryptoKey,
  owner: string,
  scope: string,
  h: History,
) {
  const items = h.items
    .filter((m) => !m.pending && !m.envelope.id.startsWith("local-"))
    .slice(-MAX_ITEMS)
    .map((m) => ({ envelope: slim(m.envelope), content: m.content }));
  const raw = h.raw.slice(-300);
  let json = JSON.stringify({ cursor: h.cursor, items, raw });
  while (json.length > MAX_CHARS && items.length) {
    items.splice(0, Math.ceil(items.length / 4));
    json = JSON.stringify({ cursor: h.cursor, items, raw });
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(owner, scope) },
    key,
    enc.encode(json),
  );
  await tx("readwrite", (s) => s.put({ iv, data }, owner + "|" + scope));
}

export async function clearHistory() {
  try {
    indexedDB.deleteDatabase(DB);
  } catch {}
}
