// The plugin toolchain end to end: scaffold -> build -> load through the real host loader.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { buildPlugin, scaffold } from './plugin.mjs';
import { initPluginAPI, installPlugin, getDynamicPlugins } from '../services/pluginLoader';

const ROOT = path.resolve(__dirname, '..');
let tmp: string;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-plugin-'));
  const store = new Map<string, string>();
  (globalThis as any).window ??= globalThis;
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('plugin toolchain', () => {
  it('builds the template and the host loader installs it with the manifest permissions', async () => {
    const r = await buildPlugin(path.join(ROOT, 'plugin-template'), { outDir: tmp });
    expect(r.errors).toEqual([]);
    expect(fs.existsSync(path.join(tmp, 'my-plugin.gutemusik'))).toBe(true);

    initPluginAPI();
    const code = fs.readFileSync(path.join(tmp, 'index.js'), 'utf8');
    expect(installPlugin(r.manifest, code)).toMatchObject({ success: true });
    const p = getDynamicPlugins().find(d => d.id === 'my-plugin');
    expect(p?.label).toBe('My Plugin');
    expect(p?.permissions).toEqual(['audio', 'ui', 'storage']);
  });

  it('scaffolds a renamed copy that builds', async () => {
    const dir = scaffold('night-notes', tmp);
    expect(fs.readFileSync(path.join(dir, 'index.tsx'), 'utf8')).toContain("id: 'night-notes'");
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).name).toBe('Night Notes');
    expect((await buildPlugin(dir, { zip: false })).errors).toEqual([]);
    expect(() => scaffold('Bad Name', tmp)).toThrow(/lowercase/);
  });

  it('fails loudly on the usual mistakes', async () => {
    const dir = scaffold('broken', tmp);
    const index = path.join(dir, 'index.tsx');
    const src = fs.readFileSync(index, 'utf8');

    fs.writeFileSync(index, src.replace("icon: 'star'", "icon: 'sparkles'"));
    expect((await buildPlugin(dir, { zip: false })).errors.join()).toMatch(/not a ChromeIcon/);

    fs.writeFileSync(index, src.replace("id: 'broken'", "id: 'brokn'"));
    expect((await buildPlugin(dir, { zip: false })).errors.join()).toMatch(/does not match manifest id/);

    fs.writeFileSync(index, `import '../../../services/pluginStorage';\n${src}`);
    expect((await buildPlugin(dir, { zip: false })).errors.join()).toMatch(/outside the plugin folder/);

    fs.writeFileSync(index, src);
    fs.writeFileSync(path.join(dir, 'View.tsx'), 'export function View() { const x: any = null; return <p>{x.boom}</p>; }');
    expect((await buildPlugin(dir, { zip: false })).errors.join()).toMatch(/view threw while rendering/);
  });
});
