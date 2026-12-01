// MusicBrainz lookups → what the booklet prints: credit rows, release facts,
// and where the Wikipedia article is.

import { creditString, MbArtistCredit, MbRecording, MbRelation, MbRelease } from './mb';

export interface CreditRow { role: string; names: string[] }

export interface ReleaseInfo {
  title: string;
  artist: string;
  date?: string;
  /** Original release of the release group, when earlier than this edition. */
  firstReleased?: string;
  country?: string;
  label?: string;
  catalog?: string;
  format?: string;
  barcode?: string;
  type?: string;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Artists credited after a "feat." / "ft." / "featuring" join phrase. */
export function featuredArtists(credit: MbArtistCredit[] | undefined): string[] {
  const out: string[] = [];
  let featuring = false;
  for (const c of credit ?? []) {
    if (featuring) out.push(c.name);
    if (/\b(feat\.?|ft\.|featuring)(\s|$)/i.test(c.joinphrase ?? '')) featuring = true;
  }
  return out;
}

/** Role label for an artist relation, or null for relation types the booklet skips. */
export function roleOf(rel: MbRelation): string | null {
  const attrs = rel.attributes ?? [];
  switch (rel.type) {
    case 'writer': return 'Written by';
    case 'composer': return 'Composer';
    case 'lyricist': return 'Lyrics';
    case 'librettist': return 'Libretto';
    case 'producer':
      if (attrs.includes('executive')) return 'Executive producer';
      if (attrs.includes('co')) return 'Co-producer';
      if (attrs.includes('additional') || attrs.includes('assistant')) return 'Additional producer';
      return 'Producer';
    case 'recording': return 'Recorded by';
    case 'mix': return 'Mixed by';
    case 'mastering': return 'Mastered by';
    case 'engineer': return 'Engineer';
    case 'audio': return 'Audio engineer';
    case 'sound': return 'Sound engineer';
    case 'programming': return 'Programming';
    case 'remixer': return 'Remixer';
    case 'arranger':
    case 'instrument arranger':
    case 'vocal arranger':
    case 'orchestrator': return 'Arrangement';
    case 'conductor': return 'Conductor';
    case 'vocal': {
      const v = attrs.find(a => /vocal/i.test(a));
      return v ? cap(v) : 'Vocals';
    }
    case 'instrument': return attrs.length ? attrs.map(cap).join(', ') : 'Instruments';
    case 'performer':
    case 'performing orchestra': return 'Performer';
    default: return null;
  }
}

// Booklet order: who wrote it, who is on it, who made it, then the players.
const ORDER = [
  'Written by', 'Composer', 'Lyrics', 'Libretto', 'Featuring',
  'Producer', 'Co-producer', 'Additional producer', 'Executive producer',
  'Recorded by', 'Engineer', 'Audio engineer', 'Sound engineer', 'Mixed by', 'Mastered by',
  'Programming', 'Remixer', 'Arrangement', 'Conductor',
];
const rank = (role: string) => {
  const i = ORDER.indexOf(role);
  if (i >= 0) return i;
  if (role === 'Samples') return 1000;
  return /vocal/i.test(role) ? 100 : 200; // vocals, then instruments and others
};

class Rows {
  private map = new Map<string, string[]>();
  add(role: string, name: string | undefined) {
    if (!name) return;
    const names = this.map.get(role) ?? [];
    if (!names.includes(name)) names.push(name);
    this.map.set(role, names);
  }
  has(role: string) { return this.map.has(role); }
  list(): CreditRow[] {
    return [...this.map.entries()]
      .map(([role, names]) => ({ role, names }))
      .sort((a, b) => rank(a.role) - rank(b.role) || a.role.localeCompare(b.role));
  }
}

function addArtistRels(rows: Rows, rels: MbRelation[] | undefined) {
  for (const r of rels ?? []) {
    if (r['target-type'] && r['target-type'] !== 'artist') continue;
    if (!r.artist) continue;
    const role = roleOf(r);
    if (role) rows.add(role, r['target-credit'] || r.artist.name);
  }
}

/**
 * Album-wide production credits from a release looked up with `artist-rels`.
 * Players credited on the release are usually per track and noisy, so only
 * writers, producers and engineers are kept.
 */
export function releaseCredits(release: MbRelease | null | undefined): CreditRow[] {
  const rows = new Rows();
  for (const r of release?.relations ?? []) {
    if (r['target-type'] && r['target-type'] !== 'artist') continue;
    if (!r.artist) continue;
    const role = roleOf(r);
    if (role && rank(role) < 100) rows.add(role, r['target-credit'] || r.artist.name);
  }
  return rows.list();
}

/**
 * Credits for a recording looked up with `artist-rels+recording-rels+work-rels+work-level-rels`:
 * writers from the performed work(s), featured artists from the artist credit,
 * producers/engineers/players from the recording, then `albumRows` (see
 * `releaseCredits`) for what the recording itself does not say, and the
 * recordings it samples.
 */
export function creditsFrom(recording: MbRecording, albumRows: CreditRow[] = []): CreditRow[] {
  const rows = new Rows();
  for (const r of recording.relations ?? []) {
    if (r['target-type'] === 'work' && r.type === 'performance' && r.work) addArtistRels(rows, r.work.relations);
  }
  for (const name of featuredArtists(recording['artist-credit'])) rows.add('Featuring', name);
  addArtistRels(rows, recording.relations);
  for (const row of albumRows) if (!rows.has(row.role)) for (const n of row.names) rows.add(row.role, n);
  for (const r of recording.relations ?? []) {
    if (r['target-type'] === 'recording' && r.type === 'samples material' && r.direction !== 'backward' && r.recording) {
      const by = creditString(r.recording['artist-credit']);
      rows.add('Samples', by ? `“${r.recording.title}” by ${by}` : `“${r.recording.title}”`);
    }
  }
  return rows.list();
}

const COUNTRY: Record<string, string> = { XW: 'Worldwide', XE: 'Europe', XU: 'Unknown' };

export function countryName(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  if (COUNTRY[code]) return COUNTRY[code];
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

const uniq = <T,>(xs: T[]) => [...new Set(xs)];

export function releaseInfo(release: MbRelease): ReleaseInfo {
  const labels = uniq((release['label-info'] ?? []).map(l => l.label?.name).filter((n): n is string => !!n));
  const catalogs = uniq((release['label-info'] ?? []).map(l => l['catalog-number']).filter((n): n is string => !!n && n !== '[none]'));
  const formats = (release.media ?? []).map(m => m.format).filter((f): f is string => !!f);
  const formatCounts = new Map<string, number>();
  for (const f of formats) formatCounts.set(f, (formatCounts.get(f) ?? 0) + 1);
  const format = [...formatCounts.entries()].map(([f, n]) => (n > 1 ? `${n}×${f}` : f)).join(' + ') || undefined;
  const rg = release['release-group'];
  const first = rg?.['first-release-date'];
  const types = [rg?.['primary-type'], ...(rg?.['secondary-types'] ?? [])].filter(Boolean);
  return {
    title: release.title,
    artist: creditString(release['artist-credit']),
    date: release.date || undefined,
    firstReleased: first && release.date && first < release.date ? first : undefined,
    country: countryName(release.country),
    label: labels.join(' / ') || undefined,
    catalog: catalogs.join(' / ') || undefined,
    format,
    barcode: release.barcode || undefined,
    type: types.join(' · ') || undefined,
  };
}

/** "1997-05-21" → "21 May 1997"; "1997-05" → "May 1997"; "1997" stays. */
export function formatMbDate(d: string | undefined): string | undefined {
  if (!d) return undefined;
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(d);
  if (!m) return d;
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const [, y, mo, day] = m;
  if (!mo) return y;
  const month = months[Number(mo) - 1] ?? mo;
  return day ? `${Number(day)} ${month} ${y}` : `${month} ${y}`;
}

/** Release facts as booklet rows, in print order, skipping what MusicBrainz does not know. */
export function releaseRows(info: ReleaseInfo): { key: string; value: string }[] {
  const rows: [string, string | undefined][] = [
    ['Label', info.label],
    ['Catalogue no.', info.catalog],
    ['Released', formatMbDate(info.date)],
    ['First released', formatMbDate(info.firstReleased)],
    ['Country', info.country],
    ['Format', info.format],
    ['Type', info.type],
    ['Barcode', info.barcode],
  ];
  return rows.filter((r): r is [string, string] => !!r[1]).map(([key, value]) => ({ key, value }));
}

export interface WikiRef { wikipedia?: string; wikidata?: string }

/** English Wikipedia title and/or Wikidata id from url relations. */
export function wikiRefs(rels: MbRelation[] | undefined): WikiRef {
  const out: WikiRef = {};
  for (const r of rels ?? []) {
    const url = r.url?.resource;
    if (!url) continue;
    if (r.type === 'wikipedia') {
      const m = /^https?:\/\/en\.wikipedia\.org\/wiki\/(.+)$/.exec(url);
      if (m && !out.wikipedia) out.wikipedia = decodeURIComponent(m[1]).replace(/_/g, ' ');
    } else if (r.type === 'wikidata') {
      const m = /wikidata\.org\/wiki\/(Q\d+)/.exec(url);
      if (m && !out.wikidata) out.wikidata = m[1];
    }
  }
  return out;
}

/** enwiki title out of a wbgetentities response. */
export function enwikiTitle(json: unknown, qid: string): string | undefined {
  const e = (json as { entities?: Record<string, { sitelinks?: { enwiki?: { title?: string } } }> })?.entities?.[qid];
  return e?.sitelinks?.enwiki?.title || undefined;
}

/** "3:05" or "1:02:05" to seconds; 0 when unparsable. */
export function durationSeconds(d: string | undefined): number {
  if (!d) return 0;
  const parts = d.split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}
