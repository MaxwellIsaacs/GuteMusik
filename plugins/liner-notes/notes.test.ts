import { describe, it, expect, beforeEach, vi } from 'vitest';
import search from './fixtures/search.json';
import recording from './fixtures/recording.json';
import release from './fixtures/release.json';
import releaseGroup from './fixtures/release-group.json';
import wikidata from './fixtures/wikidata.json';
import wikiSummary from './fixtures/wiki-summary.json';
import { MbRecording, MbRelease } from './mb';
import { fold, normalizeTitle, pickRecording, pickRelease, recordingSearchQuery } from './match';
import { creditsFrom, featuredArtists, formatMbDate, releaseCredits, releaseInfo, releaseRows, wikiRefs, enwikiTitle, roleOf } from './parse';
import { BoundedCache, KV } from './cache';
import { cache, cachedLinerNotes, Deps, loadLinerNotes } from './data';

const recs = (search as { recordings: MbRecording[] }).recordings;
const rec = recording as unknown as MbRecording;
const rel = release as unknown as MbRelease;
const query = { title: 'Glass Harbour (feat. Mira Vale) - 2019 Remaster', artist: 'The Paper Lanterns', album: 'Low Tide Hymns (Deluxe Edition)', duration: 245 };

describe('title matching', () => {
  it('normalizes edition noise away and keeps real parentheses', () => {
    expect(normalizeTitle('Glass Harbour - 2019 Remaster')).toBe('glass harbour');
    expect(normalizeTitle('Low Tide Hymns (Deluxe Edition)')).toBe('low tide hymns');
    expect(normalizeTitle('Song (feat. X) [Explicit]')).toBe('song');
    expect(normalizeTitle('(I Can’t Get No) Satisfaction')).toBe('i can t get no satisfaction');
    expect(normalizeTitle('Hello - Goodbye')).toBe('hello goodbye');
    expect(normalizeTitle('Café & Bar')).toBe('cafe and bar');
    expect(fold('  AC/DC ')).toBe('ac dc');
  });

  it('builds an escaped phrase query on the cleaned title', () => {
    expect(recordingSearchQuery({ title: 'Say "Hi" - Remastered', artist: 'A\\B' })).toBe('recording:"Say \\"Hi\\"" AND artist:"A\\\\B"');
  });

  it('picks the studio recording by the right artist over a live cut and a cover', () => {
    expect(pickRecording(recs, query)?.id).toBe('rec-studio');
    expect(pickRecording(recs, { ...query, artist: 'Nobody' })).toBeNull();
    expect(pickRecording(recs, { ...query, title: 'Different Song' })).toBeNull();
  });

  it('picks the earliest official album release matching the library album, not the compilation', () => {
    const studio = recs.find(r => r.id === 'rec-studio')!;
    expect(pickRelease(studio.releases, query.album)?.id).toBe('rel-uk');
    expect(pickRelease(studio.releases, 'The Best of The Paper Lanterns')?.id).toBe('rel-best');
    expect(pickRelease(studio.releases)?.id).toBe('rel-uk');
    expect(pickRelease([], 'x')).toBeNull();
  });
});

describe('credits', () => {
  it('reads featured artists from the join phrases', () => {
    expect(featuredArtists(rec['artist-credit'])).toEqual(['Mira Vale']);
    expect(featuredArtists([{ name: 'A', joinphrase: ' & ', artist: { id: 'a', name: 'A' } }, { name: 'B', artist: { id: 'b', name: 'B' } }])).toEqual([]);
  });

  it('maps relation types and attributes to booklet roles', () => {
    expect(roleOf({ type: 'producer', attributes: ['executive'] })).toBe('Executive producer');
    expect(roleOf({ type: 'vocal', attributes: ['background vocals'] })).toBe('Background vocals');
    expect(roleOf({ type: 'vocal', attributes: ['guest'] })).toBe('Vocals');
    expect(roleOf({ type: 'instrument', attributes: ['bass guitar'] })).toBe('Bass guitar');
    expect(roleOf({ type: 'publishing' })).toBeNull();
  });

  it('collects writers, featuring, production, players and samples in booklet order', () => {
    const rows = creditsFrom(rec, releaseCredits(rel));
    expect(rows).toEqual([
      { role: 'Written by', names: ['Jonah Reyes'] },
      { role: 'Composer', names: ['Ellen Marsh'] },
      { role: 'Lyrics', names: ['Jonah Reyes'] },
      { role: 'Featuring', names: ['Mira Vale'] },
      { role: 'Producer', names: ['Nadia Holm'] },
      { role: 'Co-producer', names: ['Jonah Reyes'] },
      { role: 'Engineer', names: ['Samuel Ortiz'] },
      { role: 'Mixed by', names: ['Tove Lind'] },
      { role: 'Mastered by', names: ['Bo Strand'] },
      { role: 'Lead vocals', names: ['Jonah Reyes'] },
      { role: 'Vocals', names: ['Mira Vale'] },
      { role: 'Electric guitar', names: ['Ellen Marsh', 'Jonah Reyes'] },
      { role: 'Samples', names: ['“Harbour Lights” by The Cold Coast'] },
    ]);
  });

  it('album credits only fill roles the recording leaves empty, and skip album players', () => {
    expect(releaseCredits(rel)).toEqual([{ role: 'Producer', names: ['Nadia Holm'] }, { role: 'Mastered by', names: ['Bo Strand'] }]);
    const bare: MbRecording = { id: 'r', title: 't' };
    expect(creditsFrom(bare, [{ role: 'Producer', names: ['X'] }])).toEqual([{ role: 'Producer', names: ['X'] }]);
    expect(creditsFrom(bare)).toEqual([]);
  });
});

describe('release info', () => {
  it('reads label, catalogue, date, country, format, barcode and type', () => {
    const info = releaseInfo(rel);
    expect(info).toMatchObject({ title: 'Low Tide Hymns', artist: 'The Paper Lanterns', label: 'Northlight Records', catalog: 'LANT 004', date: '2009-10-12', country: 'United Kingdom', format: 'CD', barcode: '5099930000000', type: 'Album' });
    expect(info.firstReleased).toBeUndefined();
    expect(releaseRows(info).map(r => r.key)).toEqual(['Label', 'Catalogue no.', 'Released', 'Country', 'Format', 'Type', 'Barcode']);
    expect(releaseRows(info)[2].value).toBe('12 October 2009');
  });

  it('formats partial dates, double formats, and reissues', () => {
    expect(formatMbDate('1997-05')).toBe('May 1997');
    expect(formatMbDate('1997')).toBe('1997');
    const info = releaseInfo({ ...rel, date: '2017-06-23', country: 'XW', media: [{ format: '12" Vinyl' }, { format: '12" Vinyl' }], 'label-info': [{ 'catalog-number': '[none]', label: null }] });
    expect(info).toMatchObject({ firstReleased: '2009-10-12', country: 'Worldwide', format: '2×12" Vinyl', label: undefined, catalog: undefined });
  });

  it('finds the English Wikipedia title or the Wikidata id', () => {
    expect(wikiRefs((releaseGroup as any).relations)).toEqual({ wikidata: 'Q4242' });
    expect(wikiRefs([{ type: 'wikipedia', url: { resource: 'https://en.wikipedia.org/wiki/OK_Computer' } }])).toEqual({ wikipedia: 'OK Computer' });
    expect(enwikiTitle(wikidata, 'Q4242')).toBe('Low Tide Hymns');
    expect(enwikiTitle({}, 'Q1')).toBeUndefined();
  });
});

function memoryKV(): KV & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: k => { data.delete(k); } };
}

describe('BoundedCache', () => {
  it('evicts least recently used past the bound, persists, and reloads', () => {
    const kv = memoryKV();
    const c = new BoundedCache<number>('k', 2, () => Infinity, () => kv);
    c.set('a', 1); c.set('b', 2);
    expect(c.get('a')).toBe(1); // a is now most recent
    c.set('c', 3);
    expect(c.get('b')).toBeUndefined();
    const again = new BoundedCache<number>('k', 2, () => Infinity, () => kv);
    expect(again.get('a')).toBe(1);
    expect(again.get('c')).toBe(3);
    expect(again.size).toBe(2);
  });

  it('expires by per-value TTL and survives corrupt storage', () => {
    const kv = memoryKV();
    let now = 0;
    const c = new BoundedCache<string>('k', 5, v => (v === 'miss' ? 10 : 100), () => kv, () => now);
    c.set('m', 'miss'); c.set('h', 'hit');
    now = 50;
    expect(c.get('m')).toBeUndefined();
    expect(c.get('h')).toBe('hit');
    kv.data.set('bad', '{not json');
    expect(new BoundedCache<string>('bad', 5, () => 1, () => kv).get('x')).toBeUndefined();
  });
});

describe('loadLinerNotes', () => {
  beforeEach(() => cache.clear());

  function fakeDeps(overrides: Partial<Record<string, unknown>> = {}) {
    const mbCalls: string[] = [];
    const jsonCalls: string[] = [];
    const deps: Deps = {
      mb: async path => {
        mbCalls.push(path);
        if (path in overrides) return overrides[path];
        if (path.startsWith('recording?')) return search;
        if (path.startsWith('recording/rec-studio')) return recording;
        if (path.startsWith('release/rel-uk')) return release;
        if (path.startsWith('release-group/rg-lowtide')) return releaseGroup;
        return null;
      },
      json: async url => {
        jsonCalls.push(url);
        if (url.includes('wikidata.org')) return wikidata;
        if (url.includes('/page/summary/Low_Tide_Hymns')) return wikiSummary;
        return null;
      },
    };
    return { deps, mbCalls, jsonCalls };
  }

  it('walks search → recording → release → release group → Wikidata → Wikipedia, reports progress, and caches', async () => {
    const { deps, mbCalls, jsonCalls } = fakeDeps();
    const updates: boolean[] = [];
    const notes = await loadLinerNotes(query, deps, n => updates.push(n.done));
    expect(updates).toEqual([false]);
    expect(mbCalls.map(p => p.split('?')[0])).toEqual(['recording', 'recording/rec-studio', 'release/rel-uk', 'release-group/rg-lowtide']);
    expect(mbCalls[0]).toContain(encodeURIComponent('recording:"Glass Harbour" AND artist:"The Paper Lanterns"'));
    expect(mbCalls[1]).toContain('inc=artist-credits+artist-rels+recording-rels+work-rels+work-level-rels+url-rels');
    expect(jsonCalls).toHaveLength(2);
    expect(notes.status).toBe('found');
    expect(notes.recording).toEqual({ id: 'rec-studio', title: 'Glass Harbour', artist: 'The Paper Lanterns feat. Mira Vale' });
    expect(notes.release?.catalog).toBe('LANT 004');
    expect(notes.story).toMatchObject({ about: 'album', title: 'Low Tide Hymns' });
    expect(notes.links.map(l => l.url)).toEqual([
      'https://musicbrainz.org/recording/rec-studio',
      'https://musicbrainz.org/release/rel-uk',
      'https://en.wikipedia.org/wiki/Low_Tide_Hymns',
    ]);
    expect(notes.credits.find(r => r.role === 'Mastered by')?.names).toEqual(['Bo Strand']);

    // Same track again: no requests. Another track from the same release: no release/wiki requests.
    expect(cachedLinerNotes(query)).toEqual(notes);
    await loadLinerNotes(query, deps);
    expect(mbCalls).toHaveLength(4);
    const salt = { id: 'rec-salt', title: 'Salt Lines', 'artist-credit': [{ name: 'The Paper Lanterns', artist: { id: 'art-lanterns', name: 'The Paper Lanterns' } }], releases: [{ id: 'rel-uk', title: 'Low Tide Hymns', status: 'Official' }] };
    const { deps: deps2, mbCalls: calls2, jsonCalls: json2 } = fakeDeps({ [`recording?query=${encodeURIComponent('recording:"Salt Lines" AND artist:"The Paper Lanterns"')}&limit=10`]: { recordings: [salt] } });
    const saltNotes = await loadLinerNotes({ title: 'Salt Lines', artist: 'The Paper Lanterns', album: 'Low Tide Hymns' }, deps2);
    expect(calls2.map(p => p.split('?')[0])).toEqual(['recording', 'recording/rec-salt']);
    expect(saltNotes.release?.id).toBe('rel-uk');
    expect(saltNotes.credits).toEqual([{ role: 'Producer', names: ['Nadia Holm'] }, { role: 'Mastered by', names: ['Bo Strand'] }]);
    expect(json2).toHaveLength(0);
  });

  it('falls back to the artist article when the album has none', async () => {
    const { deps, mbCalls } = fakeDeps({ 'release-group/rg-lowtide?inc=url-rels': { id: 'rg-lowtide', title: 'x', relations: [] }, 'artist/art-lanterns?inc=url-rels': { id: 'art-lanterns', name: 'The Paper Lanterns', relations: [{ type: 'wikipedia', url: { resource: 'https://en.wikipedia.org/wiki/Low_Tide_Hymns' } }] } });
    const notes = await loadLinerNotes(query, deps);
    expect(mbCalls.at(-1)).toBe('artist/art-lanterns?inc=url-rels');
    expect(notes.story?.about).toBe('artist');
  });

  it('caches a miss, and does not cache a failure', async () => {
    const { deps } = fakeDeps({});
    const none = await loadLinerNotes({ title: 'Unknown', artist: 'Nobody' }, deps);
    expect(none).toEqual({ status: 'none', done: true, credits: [], links: [] });
    expect(cachedLinerNotes({ title: 'Unknown', artist: 'Nobody' })).toEqual(none);

    const failing: Deps = { mb: vi.fn().mockRejectedValue(new Error('MusicBrainz 503')), json: async () => null };
    await expect(loadLinerNotes(query, failing)).rejects.toThrow('503');
    expect(cachedLinerNotes(query)).toBeUndefined();
  });

  it('stops after an abort without caching the partial result', async () => {
    const ctl = new AbortController();
    const { deps } = fakeDeps();
    const mb = deps.mb;
    deps.mb = async (p, s) => { const r = await mb(p, s); if (p.startsWith('recording/')) ctl.abort(); return r; };
    await expect(loadLinerNotes(query, deps, undefined, ctl.signal)).rejects.toThrow(/Abort/);
    expect(cachedLinerNotes(query)).toBeUndefined();
  });
});
