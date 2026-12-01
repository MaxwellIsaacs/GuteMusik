import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { RustLibrary, emptyLibrary, enabledSources, sameEnabled, shareLibrary, shareList } from './rustLibrary';

describe('enabledSources', () => {
  it('keeps a source enabled while its connection is still being checked', () => {
    expect(enabledSources({ navidromeConnected: false, navidromeConnecting: true, spotifyStatus: 'checking' }))
      .toEqual({ navidrome: true, spotify: true });
  });

  it('drops a source once the check says it is gone', () => {
    expect(enabledSources({ navidromeConnected: false, navidromeConnecting: false, spotifyStatus: 'signed-out' }))
      .toEqual({ navidrome: false, spotify: false });
  });

  it('signing-in keeps the cached Spotify library on screen', () => {
    expect(enabledSources({ navidromeConnected: true, navidromeConnecting: false, spotifyStatus: 'signing-in' }))
      .toEqual({ navidrome: true, spotify: true });
  });

  it('sameEnabled compares both flags', () => {
    expect(sameEnabled({ navidrome: true, spotify: false }, { navidrome: true, spotify: false })).toBe(true);
    expect(sameEnabled({ navidrome: true, spotify: false }, { navidrome: true, spotify: true })).toBe(false);
  });
});

describe('shareLibrary (structural sharing across library_get)', () => {
  const lib = (albums: any[]): RustLibrary => ({ ...emptyLibrary(), albums, sources: ['navidrome'] });
  const a1 = { id: 'a', title: 'A', artist: 'X', trackCount: 1, size: 'small', cover: 'c' };
  const a2 = { id: 'b', title: 'B', artist: 'X', trackCount: 1, size: 'small', cover: 'c' };

  it('returns the previous library when nothing changed', () => {
    const prev = lib([a1, a2]);
    const next = lib([structuredClone(a1), structuredClone(a2)]);
    expect(shareLibrary(prev, next)).toBe(prev);
  });
  it('keeps unchanged items by identity and swaps in changed ones', () => {
    const prev = lib([a1, a2]);
    const next = lib([structuredClone(a1), { ...a2, title: 'B2' }]);
    const out = shareLibrary(prev, next);
    expect(out).not.toBe(prev);
    expect(out.albums[0]).toBe(a1);
    expect(out.albums[1].title).toBe('B2');
  });
  it('re-uses items that moved position', () => {
    const prev = lib([a1, a2]);
    const out = shareList(prev.albums, [structuredClone(a2), structuredClone(a1)]);
    expect(out[0]).toBe(a2);
    expect(out[1]).toBe(a1);
    expect(out).not.toBe(prev.albums);
  });
});
