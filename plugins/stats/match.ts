// Matching scrobbled names to the merged library, so Stats rows open real
// artist/album pages and top tracks play. Pure; reuses the radio's name
// normalization. Navidrome copies win over Spotify ones.

import { Album, Artist } from '../../types';
import { normArtist, normTitle } from '../radio/match';
import { sourceOfId } from '../../services/library/ids';

export interface LibraryIndex {
  artist(name: string): Artist | null;
  album(artist: string, title: string): Album | null;
}

const isLocal = (x: { id: string; source?: string }) => (x.source ?? sourceOfId(x.id)) === 'navidrome';

function put<T extends { id: string; source?: string }>(m: Map<string, T>, k: string, v: T) {
  if (!k) return;
  const cur = m.get(k);
  if (!cur || (!isLocal(cur) && isLocal(v))) m.set(k, v);
}

export const albumKey = (artist: string, title: string) => `${normArtist(artist)}|${normTitle(title)}`;

export function libraryIndex(artists: Artist[], albums: Album[]): LibraryIndex {
  const byArtist = new Map<string, Artist>();
  for (const a of artists) put(byArtist, normArtist(a.name), a);
  const byAlbum = new Map<string, Album>();
  for (const a of albums) put(byAlbum, albumKey(a.artist, a.title), a);
  return {
    artist: name => byArtist.get(normArtist(name)) ?? null,
    album: (artist, title) => byAlbum.get(albumKey(artist, title)) ?? null,
  };
}
