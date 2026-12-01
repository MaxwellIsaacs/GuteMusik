import { PluginStorageAPI } from '../types';

/**
 * Per-plugin key/value storage (localStorage, JSON). Shared by PluginProvider
 * and by plugin code that runs outside a provider (background services,
 * settings panels). Not for secrets: use `credentialStore` for those.
 */
export function createPluginStorage(pluginId: string): PluginStorageAPI {
  const prefix = `gutemusik:plugin:${pluginId}:`;
  return {
    get: <T = unknown,>(key: string): T | null => {
      try {
        const raw = localStorage.getItem(prefix + key);
        return raw !== null ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    set: (key: string, value: unknown) => {
      try { localStorage.setItem(prefix + key, JSON.stringify(value)); } catch { /* quota / no storage */ }
    },
    remove: (key: string) => {
      try { localStorage.removeItem(prefix + key); } catch { /* no storage */ }
    },
  };
}
