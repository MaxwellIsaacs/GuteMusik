import { describe, it, expect } from 'vitest';
import { Track } from '../../types';
import {
  addTracks, createLocal, dedupeTracks, deleteLocal, duplicateLocal, emptyDoc, isLocalPlaylistId, isPlayable,
  localToTrack, migrateDoc, mosaicCovers, moveItem, moveTrack, removeTrackAt, shuffled, snapshotTrack, sortLocal,
  toPlaylist, updateInfo, setNavidromeId, storableCover, resolveCover,
} from './localPlaylists';
import { PLACEHOLDER_COVER } from '../../utils/placeholders';

const tr = (id: string, extra: Partial<Track> = {}): Track => ({
  id, title: `T ${id}`, artist: 'A', album: 'Al', duration: '3:00', bitrate: '320', format: 'MP3', liked: true, ...extra,
});

const seed = () => createLocal(emptyDoc(), { id: 'local:1', name: ' Mix ', description: ' d ', tracks: [tr('n1'), tr('spotify:track:s1')] }, 100);

describe('migrateDoc', () => {
  it('returns an empty doc for nothing or junk', () => {
    expect(migrateDoc(undefined)).toEqual(emptyDoc());
    expect(migrateDoc(42)).toEqual(emptyDoc());
    expect(migrateDoc({ playlists: 'x' })).toEqual(emptyDoc());
  });

  it('keeps valid playlists, drops malformed ones and duplicate ids', () => {
    const d = migrateDoc({
      version: 1,
      playlists: [
        { id: 'local:a', name: 'A', createdAt: 5, tracks: [{ id: 'spotify:track:x', title: 'X' }, { title: 'no id' }, null] },
        { id: 'local:a', name: 'dupe' },
        { id: 'nd-1', name: 'not local' },
        { name: 'no id' },
      ],
    }, 999);
    expect(d.playlists).toHaveLength(1);
    const p = d.playlists[0];
    expect(p).toMatchObject({ id: 'local:a', name: 'A', description: '', createdAt: 5, updatedAt: 5 });
    expect(p.tracks).toEqual([{ id: 'spotify:track:x', source: 'spotify', title: 'X', artist: 'Unknown Artist', album: '', duration: '' }]);
  });

  it('accepts a bare v0 array and fills defaults', () => {
    const d = migrateDoc([{ id: 'local:b', name: '  ', tracks: [{ id: 'n1', source: 'navidrome', cover: 'c', artists: [{ name: 'Z', id: 'z' }, { bad: 1 }] }] }], 7);
    expect(d.version).toBe(1);
    expect(d.playlists[0]).toMatchObject({ name: 'Untitled playlist', createdAt: 7 });
    expect(d.playlists[0].tracks[0]).toMatchObject({ source: 'navidrome', cover: 'c', artists: [{ name: 'Z', id: 'z' }] });
  });

  it('round-trips its own output', () => {
    const { doc } = seed();
    expect(migrateDoc(JSON.parse(JSON.stringify(setNavidromeId(doc, 'local:1', 'nd9', 200))))).toEqual(setNavidromeId(doc, 'local:1', 'nd9', 200));
  });
});

describe('snapshots', () => {
  it('keeps only the render/play fields and infers the source', () => {
    const s = snapshotTrack(tr('spotify:track:s', { albumId: 'spotify:album:a', cover: 'u', artists: [{ name: 'A', id: 'spotify:artist:1' }] }));
    expect(s).toEqual({
      id: 'spotify:track:s', source: 'spotify', title: 'T spotify:track:s', artist: 'A', album: 'Al', duration: '3:00',
      albumId: 'spotify:album:a', cover: 'u', artists: [{ name: 'A', id: 'spotify:artist:1' }],
    });
    expect(localToTrack(s)).toMatchObject({ id: s.id, source: 'spotify', liked: false, cover: 'u' });
  });

  it('builds a mosaic of up to four distinct covers, skipping placeholders', () => {
    expect(mosaicCovers([{ cover: 'a' }, { cover: 'a' }, {}, { cover: PLACEHOLDER_COVER }, { cover: 'b' }, { cover: 'c' }, { cover: 'd' }, { cover: 'e' }]))
      .toEqual(['a', 'b', 'c', 'd']);
  });

  it('maps to the shared Playlist shape with no single source', () => {
    const { playlist } = seed();
    const p = toPlaylist(playlist);
    expect(p).toMatchObject({ id: 'local:1', title: 'Mix', desc: 'd', count: 2, local: true, cover: PLACEHOLDER_COVER, covers: [] });
    expect(p.source).toBeUndefined();
  });
});

describe('covers', () => {
  const nd = 'http://nd:4533/rest/getCoverArt?u=me&p=enc%3A70617373&v=1.16.1&c=x&f=json&id=al-7&size=300';
  it('stores Navidrome covers without the login and re-signs them', () => {
    const s = snapshotTrack(tr('n1', { cover: nd }));
    expect(s.cover).toBe('navidrome-cover:al-7');
    expect(JSON.stringify(s)).not.toContain('enc');
    expect(localToTrack(s, id => `signed/${id}`).cover).toBe('signed/al-7');
    expect(localToTrack(s, null).cover).toBeUndefined();
    expect(resolveCover('https://i.scdn.co/image/x', null)).toBe('https://i.scdn.co/image/x');
    expect(storableCover(PLACEHOLDER_COVER)).toBeUndefined();
  });

  it('migrates covers saved as signed URLs', () => {
    const d = migrateDoc({ playlists: [{ id: 'local:z', name: 'Z', tracks: [{ id: 'n1', cover: nd }] }] });
    expect(d.playlists[0].tracks[0].cover).toBe('navidrome-cover:al-7');
  });

  it('mosaic resolves and skips covers it cannot sign', () => {
    expect(mosaicCovers([{ cover: 'navidrome-cover:a' }, { cover: 'u1' }], null)).toEqual(['u1']);
    expect(mosaicCovers([{ cover: 'navidrome-cover:a' }, { cover: 'navidrome-cover:a' }, { cover: 'u1' }], id => 's:' + id)).toEqual(['s:a', 'u1']);
  });
});

describe('edits', () => {
  it('creates trimmed, deduped playlists', () => {
    const { doc, playlist } = createLocal(emptyDoc(), { id: 'local:x', name: '', tracks: [tr('a'), tr('a'), tr('b')] }, 1);
    expect(playlist.name).toBe('Untitled playlist');
    expect(playlist.tracks.map(t => t.id)).toEqual(['a', 'b']);
    expect(doc.playlists).toHaveLength(1);
    expect(isLocalPlaylistId('local:x')).toBe(true);
    expect(isLocalPlaylistId('spotify:playlist:1')).toBe(false);
  });

  it('renames, allows clearing the description, ignores a blank name', () => {
    const { doc } = seed();
    const a = updateInfo(doc, 'local:1', { name: 'New', description: '' }, 5);
    expect(a.playlists[0]).toMatchObject({ name: 'New', description: '', updatedAt: 5 });
    expect(updateInfo(doc, 'local:1', { name: '  ' }, 5).playlists[0].name).toBe('Mix');
    expect(updateInfo(doc, 'nope', { name: 'x' }, 5)).toBe(doc);
  });

  it('adds only tracks not already there', () => {
    const { doc } = seed();
    const r = addTracks(doc, 'local:1', [tr('n1'), tr('n2'), tr('n2'), tr('spotify:track:s2')], 9);
    expect(r.added).toBe(2);
    expect(r.skipped).toBe(2);
    expect(r.doc.playlists[0].tracks.map(t => t.id)).toEqual(['n1', 'spotify:track:s1', 'n2', 'spotify:track:s2']);
    const none = addTracks(r.doc, 'local:1', [tr('n1')], 10);
    expect(none.doc).toBe(r.doc);
    expect(addTracks(doc, 'missing', [tr('q')], 1)).toMatchObject({ added: 0, skipped: 1 });
  });

  it('removes by index and ignores out-of-range', () => {
    const { doc } = seed();
    expect(removeTrackAt(doc, 'local:1', 0, 2).playlists[0].tracks.map(t => t.id)).toEqual(['spotify:track:s1']);
    expect(removeTrackAt(doc, 'local:1', 5, 2)).toBe(doc);
  });

  it('duplicates with a new id and deletes', () => {
    const { doc } = seed();
    const d = duplicateLocal(doc, 'local:1', 'local:2', 3);
    expect(d.playlist).toMatchObject({ id: 'local:2', name: 'Mix (copy)', createdAt: 3 });
    expect(d.playlist!.tracks).toEqual(doc.playlists[0].tracks);
    expect(d.playlist!.tracks[0]).not.toBe(doc.playlists[0].tracks[0]);
    expect(duplicateLocal(doc, 'nope', 'local:3', 3).playlist).toBeNull();
    expect(deleteLocal(d.doc, 'local:1').playlists.map(p => p.id)).toEqual(['local:2']);
    expect(deleteLocal(doc, 'nope')).toBe(doc);
  });

  it('sorts newest-edited first', () => {
    const { doc } = seed();
    const two = createLocal(doc, { id: 'local:2', name: 'B' }, 50).doc;
    expect(sortLocal(two.playlists).map(p => p.id)).toEqual(['local:1', 'local:2']);
    expect(sortLocal(updateInfo(two, 'local:2', { name: 'C' }, 500).playlists).map(p => p.id)).toEqual(['local:2', 'local:1']);
  });
});

describe('reorder', () => {
  it('moves items in both directions and clamps', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(['a', 'b', 'c', 'd'], 3, 1)).toEqual(['a', 'd', 'b', 'c']);
    expect(moveItem(['a', 'b', 'c'], 1, 99)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b', 'c'], 1, -4)).toEqual(['b', 'a', 'c']);
    const same = ['a', 'b'];
    expect(moveItem(same, 1, 1)).toBe(same);
    expect(moveItem(same, 7, 0)).toBe(same);
  });

  it('moveTrack only touches the doc when something moves', () => {
    const { doc } = seed();
    const m = moveTrack(doc, 'local:1', 1, 0, 4);
    expect(m.playlists[0].tracks.map(t => t.id)).toEqual(['spotify:track:s1', 'n1']);
    expect(m.playlists[0].updatedAt).toBe(4);
    expect(moveTrack(doc, 'local:1', 0, 0, 4)).toBe(doc);
  });
});

describe('playback helpers', () => {
  it('a track is playable only while its source is connected', () => {
    expect(isPlayable(tr('n1'), { navidrome: true, spotify: false })).toBe(true);
    expect(isPlayable(tr('spotify:track:1'), { navidrome: true, spotify: false })).toBe(false);
    expect(isPlayable(tr('x', { source: 'spotify' }), { navidrome: false, spotify: true })).toBe(true);
  });

  it('shuffles a copy, keeping every item', () => {
    const src = [1, 2, 3, 4, 5];
    let i = 0;
    const seq = [0.1, 0.9, 0.5, 0.3];
    const out = shuffled(src, () => seq[i++ % seq.length]);
    expect(out).not.toBe(src);
    expect([...out].sort()).toEqual(src);
    expect(src).toEqual([1, 2, 3, 4, 5]);
  });

  it('dedupes by id keeping the first', () => {
    expect(dedupeTracks([{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'a', n: 3 }])).toEqual([{ id: 'a', n: 1 }, { id: 'b', n: 2 }]);
  });
});
