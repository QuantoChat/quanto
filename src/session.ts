// IndexedDB structured-clones a non-extractable CryptoKey. Never store passwords
// or plaintext private keys. This deliberately trusts this browser until logout.
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("quanto-session", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("session");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(Error("This browser cannot keep you signed in."));
  });
}
export async function sessionKey(
  key?: CryptoKey | null,
): Promise<CryptoKey | null> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(
        "session",
        key === undefined ? "readonly" : "readwrite",
      );
      const store = tx.objectStore("session");
      const request =
        key === undefined
          ? store.get("key")
          : key === null
            ? store.delete("key")
            : store.put(key, "key");
      let value: CryptoKey | null = null;
      request.onsuccess = () => {
        value = key === undefined ? request.result || null : key;
      };
      tx.oncomplete = () => resolve(value);
      tx.onerror = () =>
        reject(Error("Could not update this device’s sign-in."));
      tx.onabort = () =>
        reject(Error("Could not update this device’s sign-in."));
    });
  } finally {
    db.close();
  }
}
