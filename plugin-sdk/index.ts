// The GuteMusik plugin SDK: everything a plugin may touch, in one import.
//
//   import { registerPlugin, usePluginAPI, type PluginDefinition } from '@gutemusik/sdk';
//
// Inside this repo (tsc, vitest) `@gutemusik/sdk` resolves to this file.
// In a plugin bundle built by `npm run plugin:build`, it resolves to a shim over
// `window.GuteMusik` (scripts/plugin.mjs), and `react` resolves to the host's
// React. The types live in ../types.ts; this file only re-exports them, so the
// SDK cannot drift from what the host implements. Guide: PLUGINS.md.

import type { PluginDefinition, PluginHostAPI, PluginStorageAPI } from '../types';
import { usePluginAPI as useHostPluginAPI } from '../context/PluginContext';
import { createPluginStorage } from '../services/pluginStorage';

export type {
  // The contract
  PluginDefinition,
  PluginManifest,
  PluginPermission,
  PluginHostAPI,
  PluginAudioAPI,
  PluginLibraryAPI,
  PluginNavAPI,
  PluginUIAPI,
  PluginStorageAPI,
  PluginIpcAPI,
  // Data the API hands you
  Track,
  Album,
  Artist,
  Playlist,
  ArtistCredit,
  ServerState,
  SourceId,
  ReleaseType,
} from '../types';
export type { ChromeIconName } from '../components/ChromeIcon';
export type { GuteMusikGlobal } from '../services/pluginLoader';

/** Register the plugin. Call once at the top level of the plugin's index.tsx; `id` must equal manifest.json's. */
export function registerPlugin(plugin: PluginDefinition): void {
  if (typeof window === 'undefined' || !window.GuteMusik) {
    console.warn(`[plugin-sdk] registerPlugin(${plugin.id}) outside the app: ignored`);
    return;
  }
  window.GuteMusik.registerPlugin(plugin);
}

/** The host API. Only inside a plugin's view, settings panel or service component. */
export function usePluginAPI(): PluginHostAPI {
  return useHostPluginAPI();
}

/** The plugin's storage outside React (module-level code, event handlers). Same data as usePluginAPI().storage. */
export function createStorage(pluginId: string): PluginStorageAPI {
  return createPluginStorage(pluginId);
}
