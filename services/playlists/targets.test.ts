import { describe, it, expect } from 'vitest';
import { Playlist } from '../../types';
import { arrangePlaylists, countByKind, kindOf, playlistTargets } from './targets';

const pl = (id: string, extra: Partial<Playlist> = {}): Playlist => ({ id, title: id, cover: '', desc: '', count: 0, ...extra });
const local = [pl('local:a', { local: true }), pl('local:b', { local: true })];
const remote = [pl('nd-1', { source: 'navidrome' }), pl('spotify:playlist:1', { source: 'spotify' }), pl('nd-2')];

describe('kindOf', () => {
  it('tells the three kinds apart', () => {
    expect(local.map(kindOf)).toEqual(['local', 'local']);
    expect(remote.map(kindOf)).toEqual(['navidrome', 'spotify', 'navidrome']);
  });
});

describe('playlistTargets', () => {
  it('lists local first, then Navidrome, never Spotify', () => {
    expect(playlistTargets(local, remote, 'nd-song').map(t => [t.playlist.id, t.disabledReason])).toEqual([
      ['local:a', undefined], ['local:b', undefined], ['nd-1', undefined], ['nd-2', undefined],
    ]);
  });

  it('greys Navidrome playlists for a Spotify track', () => {
    const t = playlistTargets(local, remote, 'spotify:track:x');
    expect(t.filter(x => x.disabledReason).map(x => x.playlist.id)).toEqual(['nd-1', 'nd-2']);
    expect(t.slice(0, 2).every(x => !x.disabledReason)).toBe(true);
  });
});

describe('arrangePlaylists', () => {
  it('groups GuteMusik, Navidrome, Spotify and filters', () => {
    expect(arrangePlaylists(local, remote).map(p => p.id)).toEqual(['local:a', 'local:b', 'nd-1', 'nd-2', 'spotify:playlist:1']);
    expect(arrangePlaylists(local, remote, 'spotify').map(p => p.id)).toEqual(['spotify:playlist:1']);
    expect(arrangePlaylists(local, remote, 'local').map(p => p.id)).toEqual(['local:a', 'local:b']);
    expect(countByKind([...local, ...remote])).toEqual({ local: 2, navidrome: 2, spotify: 1 });
  });
});
