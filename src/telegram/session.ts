/**
 * The Telegram login (an MTProto session string) is full access to the Telegram account.
 * It is kept only on this device, encrypted with the Quanto vault key, and never sent to the relay.
 */
const DB = "quanto-telegram",
  STORE = "s";
const enc = new TextEncoder(),
  dec = new TextDecoder();
const aad = (owner: string) => enc.encode("quanto.telegram.v1|" + owner);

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
type Rec = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };

export async function hasTgSession(owner: string): Promise<boolean> {
  try {
    return !!(await tx("readonly", (s) => s.getKey(owner)));
  } catch {
    return false;
  }
}
export async function loadTgSession(
  key: CryptoKey,
  owner: string,
): Promise<string | null> {
  try {
    const rec = (await tx("readonly", (s) => s.get(owner))) as Rec | undefined;
    if (!rec) return null;
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: rec.iv, additionalData: aad(owner) },
      key,
      rec.data,
    );
    const text = dec.decode(plain);
    return text.length > 0 && text.length < 20_000 ? text : null;
  } catch {
    return null;
  }
}
export async function saveTgSession(
  key: CryptoKey,
  owner: string,
  session: string,
) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(owner) },
    key,
    enc.encode(session),
  );
  await tx("readwrite", (s) => s.put({ iv, data } satisfies Rec, owner));
}
export async function clearTgSession(owner: string) {
  try {
    await tx("readwrite", (s) => s.delete(owner));
  } catch {}
}
