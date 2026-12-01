import { load } from '@tauri-apps/plugin-store';

export interface ServerCredentials {
  url: string;
  username: string;
  password: string;
}

const STORE_PATH = 'credentials.json';
const KEY = 'server-config';

let storePromise: ReturnType<typeof load> | null = null;

function getStore() {
  if (!storePromise) {
    storePromise = load(STORE_PATH);
  }
  return storePromise;
}

export async function saveCredentials(creds: ServerCredentials): Promise<void> {
  const store = await getStore();
  await store.set(KEY, creds);
  await store.save();
}

export async function loadCredentials(): Promise<ServerCredentials | null> {
  try {
    const store = await getStore();
    const val = await store.get<ServerCredentials>(KEY);
    return val ?? null;
  } catch {
    return null;
  }
}

export async function clearCredentials(): Promise<void> {
  const store = await getStore();
  await store.delete(KEY);
  await store.save();
}

// ─── Plugin secrets (API tokens, session keys) ─────────────────
// Same app-data store as the server password, never localStorage. Keys are
// namespaced `secret:<name>`; values are small JSON objects.

export async function saveSecret<T>(name: string, value: T): Promise<void> {
  const store = await getStore();
  await store.set(`secret:${name}`, value);
  await store.save();
}

export async function loadSecret<T>(name: string): Promise<T | null> {
  try {
    const store = await getStore();
    const val = await store.get<T>(`secret:${name}`);
    return val ?? null;
  } catch {
    return null;
  }
}

export async function clearSecret(name: string): Promise<void> {
  const store = await getStore();
  await store.delete(`secret:${name}`);
  await store.save();
}
