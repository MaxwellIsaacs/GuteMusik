// Liner Notes data: MusicBrainz (recording search → recording lookup →
// release lookup → release-group lookup) and Wikipedia (summary, found through
// MusicBrainz url relations or Wikidata sitelinks).
//
// MusicBrainz allows 1 request/s per client and asks for a meaningful
// User-Agent. Requests go through the app-wide `musicbrainz` queue in
// services/rateLimit (1.1 s spacing, shared with the artist/album enrichment),
// so this view and the rest of the app together stay under the limit. WebKit
// does not let fetch() override User-Agent; the header is sent anyway (as the
// existing MusicBrainz source does) and `fmt=json` is always set.
//
// Results are cached per recording and per release (memory + localStorage, 200
// entries), so revisiting a track costs nothing and a second track from the
// same album skips the release, release-group and Wikipedia calls.

import { fetchWithTimeout, rateLimitedFetch } from '../../services/rateLimit';
import { USER_AGENT } from '../../services/sources/types';
import { BoundedCache } from './cache';
import { MbArtist, MbRecording, MbRecordingSearch, MbRelease, MbReleaseGroup, creditString } from './mb';
import { fold, normalizeTitle, pickRecording, pickRelease, recordingSearchQuery, TrackQuery } from './match';
import { CreditRow, ReleaseInfo, creditsFrom, enwikiTitle, releaseCredits, releaseInfo, wikiRefs } from './parse';

export interface Story {
  about: 'album' | 'artist';
  title: string;
  extract: string;
  url: string;
}

export interface Link { label: string; url: string }

export interface LinerNotes {
  /** 'none': MusicBrainz has no recording matching the track. */
  status: 'found' | 'none';
  /** False while later steps are still loading (release, story). */
  done: boolean;
  recording?: { id: string; title: string; artist: string };
  credits: CreditRow[];
  /** undefined while loading; null when the recording has no release to show. */
  release?: (ReleaseInfo & { id: string }) | null;
  /** undefined while loading; null when Wikipedia has nothing. */
  story?: Story | null;
  links: Link[];
}

interface AlbumPart {
  release: ReleaseInfo & { id: string };
  groupId?: string;
  albumCredits: CreditRow[];
  story: Story | null;
}

export interface Deps {
  /** MusicBrainz WS2 GET of `path` (e.g. `recording?query=...`); null on 404, throws on other failures. */
  mb: (path: string, signal?: AbortSignal) => Promise<unknown | null>;
  /** Plain JSON GET (Wikipedia, Wikidata); null on any failure. */
  json: (url: string, signal?: AbortSignal) => Promise<unknown | null>;
}

const MB = 'https://musicbrainz.org/ws/2/';

export const liveDeps: Deps = {
  mb: (path, signal) => rateLimitedFetch('musicbrainz', async () => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url = `${MB}${path}${path.includes('?') ? '&' : '?'}fmt=json`;
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal, timeout: 12000 });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`MusicBrainz ${res.status}`);
    return res.json();
  }, signal),
  json: async (url, signal) => {
    try {
      const res = await fetchWithTimeout(url, { signal, timeout: 8000 });
      return res.ok ? await res.json() : null;
    } catch (e) {
      if (signal?.aborted) throw e;
      return null;
    }
  },
};

const DAY = 86_400_000;
type Cached = { kind: 'rec'; notes: LinerNotes; releaseId?: string } | { kind: 'rel'; album: AlbumPart };
export const cache = new BoundedCache<Cached>(
  'gutemusik:liner-notes:v1',
  200,
  v => (v.kind === 'rec' && v.notes.status === 'none' ? 3 * DAY : 60 * DAY),
);

export const recordingKey = (q: TrackQuery) => `rec:${fold(q.artist)}|${normalizeTitle(q.title)}|${q.album ? normalizeTitle(q.album) : ''}`;
const releaseKey = (id: string) => `rel:${id}`;

const RECORDING_INC = 'artist-credits+artist-rels+recording-rels+work-rels+work-level-rels+url-rels';
const RELEASE_INC = 'artist-credits+labels+release-groups+artist-rels+url-rels';

async function wikiSummary(deps: Deps, title: string, signal?: AbortSignal): Promise<Omit<Story, 'about'> | null> {
  const j = await deps.json(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, signal) as
    { type?: string; title?: string; extract?: string; content_urls?: { desktop?: { page?: string } } } | null;
  if (!j || j.type === 'disambiguation' || !j.extract?.trim()) return null;
  return {
    title: j.title || title,
    extract: j.extract.trim(),
    url: j.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
  };
}

/** Wikipedia summary for an entity's url relations: the enwiki link, else Wikidata's enwiki sitelink. */
async function storyFor(deps: Deps, rels: Parameters<typeof wikiRefs>[0], signal?: AbortSignal): Promise<Omit<Story, 'about'> | null> {
  const ref = wikiRefs(rels);
  let title = ref.wikipedia;
  if (!title && ref.wikidata) {
    const j = await deps.json(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ref.wikidata}&props=sitelinks&sitefilter=enwiki&format=json&origin=*`, signal);
    title = enwikiTitle(j, ref.wikidata);
  }
  return title ? wikiSummary(deps, title, signal) : null;
}

function check(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

function links(rec: { id: string } | undefined, release: { id: string } | null | undefined, story: Story | null | undefined): Link[] {
  const out: Link[] = [];
  if (rec) out.push({ label: 'MusicBrainz recording', url: `https://musicbrainz.org/recording/${rec.id}` });
  if (release) out.push({ label: 'MusicBrainz release', url: `https://musicbrainz.org/release/${release.id}` });
  if (story) out.push({ label: story.about === 'album' ? 'Wikipedia, album' : 'Wikipedia, artist', url: story.url });
  return out;
}

async function loadAlbum(deps: Deps, releaseId: string, artistId: string | undefined, signal?: AbortSignal): Promise<AlbumPart | null> {
  const hit = cache.get(releaseKey(releaseId));
  if (hit?.kind === 'rel') return hit.album;
  const release = await deps.mb(`release/${releaseId}?inc=${RELEASE_INC}`, signal) as MbRelease | null;
  check(signal);
  if (!release) return null;
  const groupId = release['release-group']?.id;
  let story: Story | null = null;
  if (groupId) {
    const rg = await deps.mb(`release-group/${groupId}?inc=url-rels`, signal) as MbReleaseGroup | null;
    check(signal);
    const s = await storyFor(deps, rg?.relations, signal);
    if (s) story = { about: 'album', ...s };
  }
  // Albums without an article: tell the artist's story instead.
  if (!story && artistId) {
    const artist = await deps.mb(`artist/${artistId}?inc=url-rels`, signal) as MbArtist | null;
    check(signal);
    const s = await storyFor(deps, artist?.relations, signal);
    if (s) story = { about: 'artist', ...s };
  }
  check(signal);
  const album: AlbumPart = { release: { id: release.id, ...releaseInfo(release) }, groupId, albumCredits: releaseCredits(release), story };
  cache.set(releaseKey(releaseId), { kind: 'rel', album });
  return album;
}

/**
 * Liner notes for a track. `onUpdate` sees the partial result after each
 * step (credits first, then release and story). Aborting stops between
 * requests and drops queued MusicBrainz calls; nothing partial is cached.
 */
export async function loadLinerNotes(q: TrackQuery, deps: Deps = liveDeps, onUpdate?: (n: LinerNotes) => void, signal?: AbortSignal): Promise<LinerNotes> {
  const key = recordingKey(q);
  const hit = cache.get(key);
  if (hit?.kind === 'rec') return hit.notes;

  const search = await deps.mb(`recording?query=${encodeURIComponent(recordingSearchQuery(q))}&limit=10`, signal) as MbRecordingSearch | null;
  check(signal);
  const found = pickRecording(search?.recordings ?? [], q);
  if (!found) {
    const none: LinerNotes = { status: 'none', done: true, credits: [], links: [] };
    cache.set(key, { kind: 'rec', notes: none });
    return none;
  }

  const rec = (await deps.mb(`recording/${found.id}?inc=${RECORDING_INC}`, signal) as MbRecording | null) ?? found;
  check(signal);
  const recording = { id: found.id, title: rec.title, artist: creditString(rec['artist-credit'] ?? found['artist-credit']) };
  const chosen = pickRelease(found.releases, q.album);
  let notes: LinerNotes = { status: 'found', done: false, recording, credits: creditsFrom(rec), links: links(recording, undefined, undefined) };
  onUpdate?.(notes);

  const firstArtist = (rec['artist-credit'] ?? found['artist-credit'])?.[0]?.artist?.id;
  const album = chosen ? await loadAlbum(deps, chosen.id, firstArtist, signal) : null;
  check(signal);
  notes = {
    ...notes,
    done: true,
    credits: creditsFrom(rec, album?.albumCredits),
    release: album?.release ?? null,
    story: album?.story ?? null,
    links: links(recording, album?.release, album?.story),
  };
  cache.set(key, { kind: 'rec', notes, releaseId: album?.release.id });
  return notes;
}

/** Cached notes for a track, if any (lets the view render a warm result on first paint). */
export function cachedLinerNotes(q: TrackQuery): LinerNotes | undefined {
  const hit = cache.get(recordingKey(q));
  return hit?.kind === 'rec' ? hit.notes : undefined;
}
