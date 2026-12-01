import { PluginDefinition, PluginHostAPI, PluginManifest, PluginStorageAPI } from '../types';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { usePluginAPI } from '../context/PluginContext';
import { createPluginStorage } from './pluginStorage';

export type { PluginManifest, PluginPermission } from '../types';

/** Bumped only on a breaking change to window.GuteMusik or PluginHostAPI. */
export const PLUGIN_API_VERSION = 1;

// Storage keys
const INSTALLED_PLUGINS_KEY = 'gutemusik:installed-plugins';

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

// Stored plugin metadata
export interface InstalledPlugin {
  manifest: PluginManifest;
  code: string; // The bundled JS code
  installedAt: number;
}

// Global registry for dynamic plugins
const dynamicPlugins: Map<string, PluginDefinition> = new Map();

/** Load failures by manifest id, for the Settings list and the import toast. */
const loadErrors: Map<string, string> = new Map();

/** Manifest of the plugin whose code is executing right now (registerPlugin reads it). */
let executing: { manifest: PluginManifest; registered: string[] } | null = null;

/** What plugin code sees as `window.GuteMusik`. Stable: only ever added to. */
export interface GuteMusikGlobal {
  /** PLUGIN_API_VERSION of the host. */
  apiVersion: number;
  /** Register a plugin. Call once, at the top level of index.js, with the manifest's id. */
  registerPlugin: (plugin: PluginDefinition) => void;
  /** The host API. Call inside a plugin view, settings panel or service. */
  usePluginAPI: () => PluginHostAPI;
  /** Per-plugin storage outside React (same store as usePluginAPI().storage). */
  createStorage: (pluginId: string) => PluginStorageAPI;

  // React and hooks: the host's single React instance (bundles must not ship their own).
  React: typeof React;
  /** react/jsx-runtime, for bundles compiled with the automatic JSX transform. */
  jsxRuntime: typeof jsxRuntime;
  useState: typeof useState;
  useEffect: typeof useEffect;
  useCallback: typeof useCallback;
  useRef: typeof useRef;
  useMemo: typeof useMemo;

  /** Tauri IPC, unchecked. Prefer usePluginAPI().ipc, which honours the `ipc` permission. */
  invoke: typeof invoke;
  /** Tauri event listen, unchecked. Prefer usePluginAPI().ipc.listen. */
  listen: typeof listen;

  createElement: typeof React.createElement;
}

// Expose registration API globally
declare global {
  interface Window {
    GuteMusik: GuteMusikGlobal;
  }
}

// Initialize the global API
export function initPluginAPI() {
  window.GuteMusik = {
    apiVersion: PLUGIN_API_VERSION,
    registerPlugin: (plugin: PluginDefinition) => {
      if (!plugin || typeof plugin.id !== 'string' || !plugin.view) {
        console.error('[Plugins] registerPlugin needs at least { id, label, icon, view }:', plugin);
        return;
      }
      const def = executing && !plugin.permissions && executing.manifest.permissions
        ? { ...plugin, permissions: executing.manifest.permissions }
        : plugin;
      executing?.registered.push(def.id);
      console.log(`[Plugins] Registered: ${def.id}`);
      dynamicPlugins.set(def.id, def);
    },
    usePluginAPI,
    createStorage: createPluginStorage,
    React,
    jsxRuntime,
    useState,
    useEffect,
    useCallback,
    useRef,
    useMemo,
    invoke,
    listen,
    createElement: React.createElement,
  };
}

// Get all installed plugins from localStorage
export function getInstalledPlugins(): InstalledPlugin[] {
  try {
    return JSON.parse(localStorage.getItem(INSTALLED_PLUGINS_KEY) || '[]');
  } catch {
    return [];
  }
}

// Save installed plugins to localStorage
function saveInstalledPlugins(plugins: InstalledPlugin[]) {
  localStorage.setItem(INSTALLED_PLUGINS_KEY, JSON.stringify(plugins));
}

/**
 * Run a plugin's code and check it registered under its manifest id. Uses the
 * Function constructor, not an inline <script>: the app CSP allows
 * 'unsafe-eval' but not inline scripts, and this way errors are caught and
 * top-level declarations stay private to the plugin.
 */
export function executePluginCode(plugin: InstalledPlugin): { ok: boolean; error?: string; registered: string[] } {
  const id = plugin.manifest.id;
  executing = { manifest: plugin.manifest, registered: [] };
  try {
    const run = new Function(`${plugin.code}\n//# sourceURL=gutemusik-plugin/${id}.js`);
    run.call(window);
    const got = executing.registered;
    if (!got.includes(id)) {
      const error = got.length
        ? `registerPlugin id "${got[0]}" does not match manifest id "${id}"`
        : 'index.js never called window.GuteMusik.registerPlugin';
      loadErrors.set(id, error);
      console.error(`[Plugins] ${id}: ${error}`);
      return { ok: false, error, registered: got };
    }
    loadErrors.delete(id);
    return { ok: true, registered: got };
  } catch (err) {
    const error = `index.js threw: ${err instanceof Error ? err.message : String(err)}`;
    loadErrors.set(id, error);
    console.error(`[Plugins] Failed to execute ${id}:`, err);
    return { ok: false, error, registered: executing?.registered ?? [] };
  } finally {
    executing = null;
  }
}

/** Why an installed plugin failed to load, if it did. */
export function getPluginLoadError(pluginId: string): string | undefined {
  return loadErrors.get(pluginId);
}

// Load all installed plugins on startup
export function loadInstalledPlugins(): PluginDefinition[] {
  const installed = getInstalledPlugins();

  for (const plugin of installed) {
    executePluginCode(plugin);
  }

  // Return all successfully registered plugins
  return Array.from(dynamicPlugins.values());
}

/** Problems with a manifest, or null when it is usable. */
export function validateManifest(m: Partial<PluginManifest> | null | undefined): string | null {
  if (!m || typeof m !== 'object') return 'Invalid manifest: not a JSON object';
  if (!m.id || !m.name || !m.version) return 'Invalid manifest: missing required fields (id, name, version)';
  if (!PLUGIN_ID_RE.test(m.id)) return `Invalid manifest: id "${m.id}" must be lowercase letters, digits and dashes`;
  return null;
}

type InstallResult = { success: boolean; error?: string; plugin?: PluginManifest };

/** Validate, run, and (only if it registered) persist a plugin. Re-installing an id replaces it. */
export function installPlugin(manifest: PluginManifest, code: string): InstallResult {
  const invalid = validateManifest(manifest);
  if (invalid) return { success: false, error: invalid };

  const newPlugin: InstalledPlugin = { manifest, code, installedAt: Date.now() };
  const ran = executePluginCode(newPlugin);
  if (!ran.ok) {
    // Refused: drop whatever it registered under a stray id.
    for (const stray of ran.registered) if (stray !== manifest.id) dynamicPlugins.delete(stray);
    return { success: false, error: `${manifest.name}: ${ran.error}`, plugin: manifest };
  }

  const installed = getInstalledPlugins();
  const existingIndex = installed.findIndex(p => p.manifest.id === manifest.id);
  if (existingIndex >= 0) installed[existingIndex] = newPlugin;
  else installed.push(newPlugin);
  saveInstalledPlugins(installed);

  return { success: true, plugin: manifest };
}

function parseManifest(text: string): PluginManifest {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid manifest.json: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Import a plugin from a .gutemusik file (zip containing manifest.json + index.js)
export async function importPlugin(file: File): Promise<InstallResult> {
  try {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(file);

    const manifestFile = zip.file('manifest.json');
    if (!manifestFile) {
      return { success: false, error: 'Invalid plugin: missing manifest.json' };
    }
    const manifest = parseManifest(await manifestFile.async('string'));

    const codeFile = zip.file('index.js');
    if (!codeFile) {
      return { success: false, error: 'Invalid plugin: missing index.js' };
    }
    return installPlugin(manifest, await codeFile.async('string'));
  } catch (err) {
    console.error('[Plugins] Import failed:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
  }
}

// Import a plugin from a folder (via FileSystemDirectoryHandle or file list)
export async function importPluginFolder(files: FileList | File[]): Promise<InstallResult> {
  try {
    const fileArray = Array.from(files);

    const manifestFile = fileArray.find(f => f.name === 'manifest.json' || f.webkitRelativePath?.endsWith('/manifest.json'));
    if (!manifestFile) {
      return { success: false, error: 'Invalid plugin folder: missing manifest.json' };
    }
    const manifest = parseManifest(await manifestFile.text());

    const codeFile = fileArray.find(f => f.name === 'index.js' || f.webkitRelativePath?.endsWith('/index.js'));
    if (!codeFile) {
      return { success: false, error: 'Invalid plugin folder: missing index.js (run `npm run plugin:build <dir>` first)' };
    }
    return installPlugin(manifest, await codeFile.text());
  } catch (err) {
    console.error('[Plugins] Folder import failed:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
  }
}

// Remove an installed plugin
export function removePlugin(pluginId: string): boolean {
  const installed = getInstalledPlugins();
  const filtered = installed.filter(p => p.manifest.id !== pluginId);

  if (filtered.length === installed.length) {
    return false; // Not found
  }

  saveInstalledPlugins(filtered);
  dynamicPlugins.delete(pluginId);
  loadErrors.delete(pluginId);

  return true;
}

// Get all dynamic plugins (for merging with built-in plugins)
export function getDynamicPlugins(): PluginDefinition[] {
  return Array.from(dynamicPlugins.values());
}

// Export a plugin to a .gutemusik file
export async function exportPlugin(pluginId: string): Promise<Blob | null> {
  const installed = getInstalledPlugins();
  const plugin = installed.find(p => p.manifest.id === pluginId);

  if (!plugin) {
    return null;
  }

  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();

  zip.file('manifest.json', JSON.stringify(plugin.manifest, null, 2));
  zip.file('index.js', plugin.code);

  return zip.generateAsync({ type: 'blob' });
}
