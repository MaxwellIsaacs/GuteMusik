// A tiny IndexedDB key/value store for the scrobble history (too big for
// localStorage). Falls back to memory when IndexedDB is unavailable.

const DB = 'gutemusik-stats';
const STORE = 'kv';

let dbp: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (dbp) return dbp;
  dbp = new Promise(resolve => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbp;
}

const memory = new Map<string, unknown>();

export async function idbGet<T>(key: string): Promise<T | null> {
  const db = await open();
  if (!db) return (memory.get(key) as T) ?? null;
  return new Promise(resolve => {
    try {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

export async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await open();
  if (!db) { memory.set(key, value); return; }
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

/** Removes every key `keep` rejects. */
export async function idbRetain(keep: (key: string) => boolean): Promise<void> {
  const db = await open();
  if (!db) { for (const k of [...memory.keys()]) if (!keep(k)) memory.delete(k); return; }
  return new Promise(resolve => {
    try {
      const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
      const req = store.getAllKeys();
      req.onsuccess = () => { for (const k of req.result) if (!keep(String(k))) store.delete(k); resolve(); };
      req.onerror = () => resolve();
    } catch { resolve(); }
  });
}
