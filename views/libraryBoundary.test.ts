// Views get library data from useLibrary() only; they never call SubsonicAPI
// detail/search methods or the spotify_api command directly.
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const EXEMPT = new Set(['views/AddMusicWizard.tsx', 'views/ServerConfig.tsx']);
const FORBIDDEN = ['api.getAlbum(', 'api.getArtist(', 'api.getPlaylist(', 'api.search(', "invoke('spotify_api'"];

const files = [
  ...readdirSync(join(root, 'views')).filter(f => f.endsWith('.tsx')).map(f => `views/${f}`),
  'App.tsx',
].filter(f => !EXEMPT.has(f));

describe('library boundary', () => {
  it('finds the views', () => {
    expect(files).toContain('views/LibraryView.tsx');
    expect(files).toContain('App.tsx');
  });

  it.each(files)('%s uses useLibrary, not SubsonicAPI or spotify_api', (file) => {
    const src = readFileSync(join(root, file), 'utf8');
    for (const needle of FORBIDDEN) expect(src.includes(needle), `${file} contains ${needle}`).toBe(false);
  });

  it('the old Spotify player plugin view is gone', () => {
    expect(existsSync(join(root, 'plugins/spotify/SpotifyPlayerView.tsx'))).toBe(false);
  });
});
