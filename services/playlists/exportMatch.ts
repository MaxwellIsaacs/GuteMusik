import { Track } from '../../types';
import { sourceOfId } from '../library/ids';
import { primaryArtist, trackKey } from '../library/normalize';

// Export of a GuteMusik playlist to Navidrome: Navidrome tracks go as they are;
// each Spotify track is swapped for a Navidrome copy with the same normalized
// artist + title (the key the library merge uses), when one exists.

const matchable = (key: string) => key.split('|').every(p => p.length > 0);
const isNavidrome = (t: Track) => (t.source ?? sourceOfId(t.id)) === 'navidrome';

/** Index of Navidrome tracks by merge key (first wins). */
export function indexNavidrome(tracks: Track[]): Map<string, Track> {
  const m = new Map<string, Track>();
  for (const t of tracks) {
    if (!isNavidrome(t)) continue;
    const k = trackKey(t);
    if (matchable(k) && !m.has(k)) m.set(k, t);
  }
  return m;
}

/** The Navidrome copy of `t` among `candidates`, or null. */
export function matchTrack(t: Track, candidates: Map<string, Track>): Track | null {
  const k = trackKey(t);
  return matchable(k) ? candidates.get(k) ?? null : null;
}

/** Search text for finding a Navidrome copy of a Spotify track. */
export const searchQueryFor = (t: Track): string => `${primaryArtist(t.artist)} ${t.title}`.trim();

export interface ExportPlan {
  /** Navidrome song ids in playlist order, deduped. */
  songIds: string[];
  /** Spotify tracks that were swapped for a Navidrome copy. */
  matched: number;
  /** Spotify tracks with no Navidrome copy (left out). */
  unmatched: Track[];
}

/**
 * Builds the Navidrome song list. `known` seeds the index (e.g. starred tracks);
 * `search` (optional) is asked for each Spotify track still unmatched, and its
 * Navidrome hits join the index. Searches run sequentially to be gentle on the server.
 */
export async function planExport(
  tracks: Track[],
  known: Track[] = [],
  search?: (query: string) => Promise<Track[]>,
): Promise<ExportPlan> {
  const index = indexNavidrome([...tracks.filter(isNavidrome), ...known]);
  const resolved: (string | null)[] = [];
  const unmatched: Track[] = [];
  let matched = 0;
  for (const t of tracks) {
    if (isNavidrome(t)) { resolved.push(t.id); continue; }
    let hit = matchTrack(t, index);
    if (!hit && search) {
      try {
        const results = await search(searchQueryFor(t));
        for (const [k, v] of indexNavidrome(results)) if (!index.has(k)) index.set(k, v);
        hit = matchTrack(t, index);
      } catch {
        hit = null;
      }
    }
    if (hit) { matched++; resolved.push(hit.id); } else { unmatched.push(t); resolved.push(null); }
  }
  const seen = new Set<string>();
  const songIds = resolved.filter((id): id is string => !!id && (seen.has(id) ? false : (seen.add(id), true)));
  return { songIds, matched, unmatched };
}

/** "Exported 40 tracks to Navidrome. 3 Spotify tracks had no Navidrome copy." */
export function exportSummary(plan: ExportPlan, name: string): string {
  const n = plan.songIds.length;
  const head = `Exported ${n} track${n === 1 ? '' : 's'} to Navidrome "${name}"`;
  const u = plan.unmatched.length;
  return u === 0 ? `${head}.` : `${head}. ${u} Spotify track${u === 1 ? '' : 's'} had no Navidrome copy.`;
}
