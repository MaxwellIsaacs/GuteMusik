import { load } from '@tauri-apps/plugin-store';
import { PlaylistDoc, emptyDoc, migrateDoc } from './localPlaylists';

// GuteMusik playlists on disk: one JSON document in the app-data store
// `playlists.json` (plugin-store, never localStorage).

const STORE_PATH = 'playlists.json';
const KEY = 'doc';

let storePromise: ReturnType<typeof load> | null = null;
const getStore = () => (storePromise ??= load(STORE_PATH));

export async function loadPlaylistDoc(): Promise<PlaylistDoc> {
  try {
    const store = await getStore();
    return migrateDoc(await store.get<unknown>(KEY));
  } catch (e) {
    console.error('Failed to load GuteMusik playlists:', e);
    return emptyDoc();
  }
}

// Writes are chained so a slow save can't land after a newer one.
let chain: Promise<void> = Promise.resolve();

export function savePlaylistDoc(doc: PlaylistDoc): Promise<void> {
  const run = async () => {
    const store = await getStore();
    await store.set(KEY, doc);
    await store.save();
  };
  const next = chain.then(run, run);
  chain = next.catch(() => {});
  return next;
}
