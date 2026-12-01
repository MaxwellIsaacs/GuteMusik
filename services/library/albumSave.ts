import { Album } from '../../types';

// Saving a Spotify album to the user's Spotify library (PUT/DELETE /me/library).
// Spotify albums replace "Download" with this toggle; Navidrome albums keep Download.

export const SAVE_ALBUM_ACTION = 'Add to library';
export const UNSAVE_ALBUM_ACTION = 'Remove from library';

export const isSpotifyAlbumId = (id: unknown): id is string =>
  typeof id === 'string' && id.startsWith('spotify:album:');

/** Button label for the album page toggle. */
export const saveButtonLabel = (saved: boolean): string => (saved ? 'In library' : 'Add to library');

export const saveToast = (nowSaved: boolean): string =>
  nowSaved ? 'Added to your library' : 'Removed from your library';

export const saveErrorToast = (e: unknown): string =>
  `Couldn't update your library: ${e instanceof Error ? e.message : String(e)}`;

/**
 * Whether a Spotify album is saved. `liked` from getAlbum (/me/library/contains)
 * is authoritative; list items (search hits) may lack it, so fall back to the
 * merged library, where every Spotify album is a saved one.
 */
export function isAlbumSaved(id: string, liked: boolean | undefined, library: Pick<Album, 'id' | 'alternates'>[]): boolean {
  if (liked !== undefined) return liked;
  return library.some(a => a.id === id || (a.alternates ?? []).some(r => r.id === id));
}

/** Context-menu action for an item: save/unsave for Spotify albums, null otherwise (keep Download). */
export function albumMenuSaveAction(
  item: { id?: unknown; duration?: unknown; liked?: boolean } | null | undefined,
  library: Pick<Album, 'id' | 'alternates'>[],
): typeof SAVE_ALBUM_ACTION | typeof UNSAVE_ALBUM_ACTION | null {
  if (!item || item.duration || !isSpotifyAlbumId(item.id)) return null;
  return isAlbumSaved(item.id, item.liked, library) ? UNSAVE_ALBUM_ACTION : SAVE_ALBUM_ACTION;
}

/**
 * Flip the saved state through `setSaved` (which applies the change optimistically
 * and reverts itself on failure), then toast. Returns the resulting saved state.
 */
export async function toggleAlbumSave(
  album: Album,
  currentlySaved: boolean,
  setSaved: (album: Album, saved: boolean) => Promise<void>,
  toast: (msg: string) => void,
): Promise<boolean> {
  const next = !currentlySaved;
  try {
    await setSaved(album, next);
    toast(saveToast(next));
    return next;
  } catch (e) {
    toast(saveErrorToast(e));
    return currentlySaved;
  }
}
