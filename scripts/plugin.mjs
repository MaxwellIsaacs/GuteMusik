#!/usr/bin/env node
// GuteMusik plugin tool.
//
//   npm run plugin:new <id>        scaffold importable-plugins/<id> from plugin-template/
//   npm run plugin:build <dir>     bundle <dir>/index.tsx -> <dir>/index.js + <dir>/<id>.gutemusik,
//                                  then load it in a sandbox and render it once (fails loudly)
//
// Bundling rules (see PLUGINS.md): `react` and `react/jsx-runtime` become the
// host's React, `@gutemusik/sdk` becomes a shim over window.GuteMusik, npm
// packages are bundled, and relative imports must stay inside the plugin folder.

import { build as esbuild } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const PERMISSIONS = ['audio', 'library', 'nav', 'ui', 'storage', 'ipc'];
/** Functions, and React.memo / forwardRef objects (e.g. Phosphor icons). */
const isComponent = c => typeof c === 'function' || (c !== null && typeof c === 'object' && '$$typeof' in c);

export function chromeIconNames() {
  return fs.readdirSync(path.join(ROOT, 'public/32x32')).filter(f => f.endsWith('.png')).map(f => f.slice(0, -4)).sort();
}

const SHIMS = {
  'react': 'module.exports = window.GuteMusik.React;',
  'react/jsx-runtime': 'module.exports = window.GuteMusik.jsxRuntime;',
  '@gutemusik/sdk': [
    'const G = () => window.GuteMusik;',
    'export const registerPlugin = (p) => G().registerPlugin(p);',
    'export const usePluginAPI = () => G().usePluginAPI();',
    'export const createStorage = (id) => G().createStorage(id);',
  ].join('\n'),
};

function hostPlugin(pluginDir) {
  return {
    name: 'gutemusik-host',
    setup(b) {
      b.onResolve({ filter: /^(react|react\/jsx-runtime|@gutemusik\/sdk)$/ }, a => ({ path: a.path, namespace: 'gutemusik-shim' }));
      b.onResolve({ filter: /^(react-dom|react\/jsx-dev-runtime)(\/.*)?$/ }, a => ({ errors: [{ text: `"${a.path}" is not available to plugins; render through your view component` }] }));
      b.onResolve({ filter: /^@gutemusik\/sdk\/testing$/ }, () => ({ errors: [{ text: '@gutemusik/sdk/testing is for *.test.tsx files only' }] }));
      b.onResolve({ filter: /^\.\.?(\/|$)/ }, a => {
        const inside = p => p === pluginDir || p.startsWith(pluginDir + path.sep);
        // Only the plugin's own files are policed; npm packages import their own files freely.
        if (!inside(a.importer) || a.importer.includes(`${path.sep}node_modules${path.sep}`)) return undefined;
        const target = path.resolve(a.resolveDir, a.path);
        if (!inside(target)) {
          return { errors: [{ text: `"${a.path}" is outside the plugin folder. Imported plugins only see @gutemusik/sdk, react and npm packages, not app modules.` }] };
        }
        return undefined;
      });
      b.onLoad({ filter: /.*/, namespace: 'gutemusik-shim' }, a => ({ contents: SHIMS[a.path], loader: 'js' }));
    },
  };
}

function readManifest(dir) {
  const file = path.join(dir, 'manifest.json');
  if (!fs.existsSync(file)) throw new Error(`${file} not found`);
  let m;
  try { m = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`manifest.json: ${e.message}`); }
  const errors = [];
  if (!m.id || !m.name || !m.version) errors.push('manifest.json needs id, name and version');
  if (m.id && !ID_RE.test(m.id)) errors.push(`manifest id "${m.id}" must be lowercase letters, digits and dashes`);
  for (const p of m.permissions ?? []) if (!PERMISSIONS.includes(p)) errors.push(`unknown permission "${p}" (valid: ${PERMISSIONS.join(', ')})`);
  return { manifest: m, errors };
}

/** Bundle a plugin folder to an IIFE string. */
export async function bundle(dir, { minify = true } = {}) {
  const pluginDir = path.resolve(dir);
  const entry = ['index.tsx', 'index.ts', 'index.jsx'].map(f => path.join(pluginDir, f)).find(f => fs.existsSync(f));
  if (!entry) throw new Error(`${pluginDir} has no index.tsx`);
  const out = await esbuild({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    jsx: 'automatic',
    minify,
    legalComments: 'none',
    logLevel: 'silent',
    // npm packages resolve from the plugin folder, then from this repo's node_modules.
    nodePaths: [path.join(ROOT, 'node_modules')],
    plugins: [hostPlugin(pluginDir)],
  });
  return out.outputFiles[0].text;
}

let mockModule;
async function loadMock() {
  if (!mockModule) {
    const out = await esbuild({ entryPoints: [path.join(ROOT, 'plugin-sdk/mock.ts')], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' });
    mockModule = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
  }
  return mockModule;
}

/**
 * Run bundled code the way the host does (window.GuteMusik, Function scope)
 * against a mock API, then render view/settings/service once. Returns
 * { errors, warnings, plugin }.
 */
export async function smokeCheck(code, manifest) {
  const errors = [];
  const warnings = [];
  const React = require('react');
  const jsxRuntime = require('react/jsx-runtime');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { createMockPluginAPI, createMemoryStorage } = await loadMock();
  const api = createMockPluginAPI({ pluginId: manifest.id });
  const registered = [];
  const GuteMusik = {
    apiVersion: 1,
    registerPlugin: p => registered.push(p),
    usePluginAPI: () => api,
    createStorage: () => createMemoryStorage(),
    React, jsxRuntime,
    useState: React.useState, useEffect: React.useEffect, useCallback: React.useCallback, useRef: React.useRef, useMemo: React.useMemo,
    invoke: cmd => Promise.reject(new Error(`no backend in smoke check (${cmd})`)),
    listen: async () => () => {},
    createElement: React.createElement,
  };
  const sandbox = { GuteMusik, console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, URL, TextEncoder, TextDecoder };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  try {
    vm.runInNewContext(`(function(){${code}\n}).call(window)`, sandbox, { filename: `${manifest.id}/index.js` });
  } catch (e) {
    errors.push(`index.js threw at load: ${e?.stack ?? e}`);
    return { errors, warnings, plugin: null };
  }
  if (registered.length === 0) errors.push('index.js never called registerPlugin');
  const plugin = registered.find(p => p?.id === manifest.id);
  if (registered.length && !plugin) errors.push(`registerPlugin id "${registered[0]?.id}" does not match manifest id "${manifest.id}"`);
  if (!plugin) return { errors, warnings, plugin: null };

  if (typeof plugin.label !== 'string' || !plugin.label) errors.push('definition needs a non-empty label');
  if (!isComponent(plugin.view)) errors.push('definition needs view: a React component');
  if (typeof plugin.icon === 'string') {
    const names = chromeIconNames();
    if (!names.includes(plugin.icon)) errors.push(`icon "${plugin.icon}" is not a ChromeIcon. Use one of: ${names.join(', ')}; or pass a component`);
  } else if (!isComponent(plugin.icon)) {
    errors.push('definition needs icon: a ChromeIcon name or a component');
  }
  for (const p of plugin.permissions ?? []) if (!PERMISSIONS.includes(p)) errors.push(`unknown permission "${p}"`);
  if (plugin.init || plugin.cleanup) warnings.push('init/cleanup are never called by the host; use `service`');

  for (const part of ['view', 'settings', 'service']) {
    if (!isComponent(plugin[part])) continue;
    try {
      const html = renderToStaticMarkup(React.createElement(plugin[part]));
      if (part === 'service' && html) warnings.push(`service rendered markup ("${html.slice(0, 40)}..."); services must render null`);
    } catch (e) {
      errors.push(`${part} threw while rendering with nothing playing and an empty library: ${e?.message ?? e}`);
    }
  }
  return { errors, warnings, plugin };
}

/** Bundle, check, and write index.js + <id>.gutemusik into `outDir` (default: the plugin folder). */
export async function buildPlugin(dir, { outDir = dir, zip = true, minify = true } = {}) {
  const { manifest, errors } = readManifest(dir);
  if (errors.length) return { manifest, errors, warnings: [] };
  let code;
  try {
    code = await bundle(dir, { minify });
  } catch (e) {
    const msgs = e.errors?.length ? e.errors.slice(0, 10).map(x => `${x.location ? `${x.location.file}:${x.location.line}: ` : ''}${x.text}`) : [e.message];
    return { manifest, errors: msgs, warnings: [] };
  }
  const check = await smokeCheck(code, manifest);
  if (check.errors.length) return { manifest, code, ...check };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'index.js'), code);
  let pkg;
  if (zip) {
    const JSZip = require('jszip');
    const z = new JSZip();
    z.file('manifest.json', JSON.stringify(manifest, null, 2));
    z.file('index.js', code);
    pkg = path.join(outDir, `${manifest.id}.gutemusik`);
    fs.writeFileSync(pkg, await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  }
  return { manifest, code, errors: [], warnings: check.warnings, package: pkg };
}

const TEMPLATE_FILES = ['manifest.json', 'index.tsx', 'View.tsx', 'bookmarks.ts', 'View.test.tsx'];

/** Copy plugin-template/ to <parent>/<id>, renaming my-plugin / My Plugin. */
export function scaffold(id, parent = path.join(ROOT, 'importable-plugins')) {
  if (!ID_RE.test(id ?? '')) throw new Error(`plugin id "${id ?? ''}" must be lowercase letters, digits and dashes (e.g. "now-playing-notes")`);
  const dest = path.join(parent, id);
  if (fs.existsSync(dest)) throw new Error(`${dest} already exists`);
  const name = id.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
  fs.mkdirSync(dest, { recursive: true });
  for (const f of TEMPLATE_FILES) {
    const src = fs.readFileSync(path.join(ROOT, 'plugin-template', f), 'utf8');
    fs.writeFileSync(path.join(dest, f), src.replaceAll('my-plugin', id).replaceAll('My Plugin', name));
  }
  return dest;
}

async function main([cmd, arg]) {
  if (cmd === 'new') {
    const dest = scaffold(arg);
    const rel = path.relative(process.cwd(), dest);
    console.log(`Created ${rel}/\n  edit   ${rel}/View.tsx (and manifest.json permissions)\n  test   npx vitest run ${rel}\n  build  npm run plugin:build ${rel}\n  then   Settings > Plugins: drop the folder or ${path.basename(dest)}.gutemusik`);
    return 0;
  }
  if (cmd === 'build') {
    if (!arg) { console.error('usage: npm run plugin:build <plugin-dir>'); return 2; }
    const r = await buildPlugin(path.resolve(arg));
    for (const w of r.warnings ?? []) console.warn(`warning: ${w}`);
    if (r.errors.length) {
      for (const e of r.errors) console.error(`error: ${e}`);
      console.error(`\n${arg}: build FAILED`);
      return 1;
    }
    console.log(`${r.manifest.id}: ok (${(r.code.length / 1024).toFixed(1)} KB). Loaded and rendered in the sandbox.`);
    console.log(`  ${path.relative(process.cwd(), path.join(path.resolve(arg), 'index.js'))}`);
    if (r.package) console.log(`  ${path.relative(process.cwd(), r.package)}  -> Settings > Plugins (drop the file or the folder)`);
    return 0;
  }
  console.error('usage:\n  npm run plugin:new <id>\n  npm run plugin:build <plugin-dir>');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => process.exit(code), e => { console.error(`error: ${e.message}`); process.exit(1); });
}
