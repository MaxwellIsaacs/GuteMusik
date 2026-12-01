import { useState, useEffect, useMemo } from 'react';
import { Album } from '../types';
import { fetchAlbumYear, getCachedAlbumYear } from '../utils/albumYear';

const MAX_CONCURRENT = 4;

/**
 * Process an array of async tasks with limited concurrency.
 * Returns results in the same order as the input.
 */
async function batchProcess<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  concurrency: number,
  signal?: AbortSignal
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      if (signal?.aborted) return;
      const i = nextIndex++;
      results[i] = await fn(items[i]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

/**
 * Enrich albums with missing release years (iTunes Search API).
 *
 * The enriched list is derived synchronously from `albums` plus the module
 * cache, so a library refresh never shows an album without its year and then
 * with it again (that bucket jump remounted the card and flashed its cover).
 * Unchanged albums keep their object identity. Lookups run with limited
 * concurrency and bump `version` once when they land.
 */
export function useEnrichedAlbums(albums: Album[]): Album[] {
  const [version, setVersion] = useState(0);

  const enriched = useMemo(() => {
    let changed = false;
    const out = albums.map(a => {
      if (a.year) return a;
      const year = getCachedAlbumYear(a.artist, a.title);
      if (!year) return a;
      changed = true;
      return { ...a, year };
    });
    return changed ? out : albums;
  }, [albums, version]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const missing = albums.filter(a => !a.year && getCachedAlbumYear(a.artist, a.title) === undefined);
    if (missing.length === 0) return;
    const controller = new AbortController();
    batchProcess(missing, a => fetchAlbumYear(a.artist, a.title), MAX_CONCURRENT, controller.signal)
      .then(results => {
        if (!controller.signal.aborted && results.some(Boolean)) setVersion(v => v + 1);
      });
    return () => { controller.abort(); };
  }, [albums]);

  return enriched;
}
