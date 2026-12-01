import { describe, expect, it, vi } from 'vitest';
import { Album } from '../../types';
import {
  SAVE_ALBUM_ACTION, UNSAVE_ALBUM_ACTION, albumMenuSaveAction, isAlbumSaved, isSpotifyAlbumId,
  saveButtonLabel, saveToast, toggleAlbumSave,
} from './albumSave';

const album = (id: string, extra: Partial<Album> = {}): Album =>
  ({ id, title: 'T', artist: 'A', trackCount: 1, size: 'medium', cover: '', ...extra });

describe('albumSave', () => {
  it('detects Spotify album ids only', () => {
    expect(isSpotifyAlbumId('spotify:album:1')).toBe(true);
    expect(isSpotifyAlbumId('spotify:track:1')).toBe(false);
    expect(isSpotifyAlbumId('al-123')).toBe(false);
    expect(isSpotifyAlbumId(undefined)).toBe(false);
  });

  it('labels and toasts', () => {
    expect(saveButtonLabel(true)).toBe('In library');
    expect(saveButtonLabel(false)).toBe('Add to library');
    expect(saveToast(true)).toBe('Added to your library');
    expect(saveToast(false)).toBe('Removed from your library');
  });

  it('prefers explicit liked, else looks in the library incl. alternates', () => {
    const lib = [album('nd1', { alternates: [{ source: 'spotify', id: 'spotify:album:2' }] }), album('spotify:album:3')];
    expect(isAlbumSaved('spotify:album:3', false, lib)).toBe(false);
    expect(isAlbumSaved('spotify:album:9', true, lib)).toBe(true);
    expect(isAlbumSaved('spotify:album:2', undefined, lib)).toBe(true);
    expect(isAlbumSaved('spotify:album:3', undefined, lib)).toBe(true);
    expect(isAlbumSaved('spotify:album:4', undefined, lib)).toBe(false);
  });

  it('menu action only for Spotify albums', () => {
    expect(albumMenuSaveAction(album('nd1'), [])).toBeNull();
    expect(albumMenuSaveAction({ id: 'spotify:track:1', duration: 3 }, [])).toBeNull();
    expect(albumMenuSaveAction(null, [])).toBeNull();
    expect(albumMenuSaveAction(album('spotify:album:1'), [])).toBe(SAVE_ALBUM_ACTION);
    expect(albumMenuSaveAction(album('spotify:album:1', { liked: true }), [])).toBe(UNSAVE_ALBUM_ACTION);
    expect(albumMenuSaveAction(album('spotify:album:1'), [album('spotify:album:1')])).toBe(UNSAVE_ALBUM_ACTION);
  });

  it('toggles, toasts, and keeps state on failure', async () => {
    const toast = vi.fn();
    const ok = vi.fn().mockResolvedValue(undefined);
    expect(await toggleAlbumSave(album('spotify:album:1'), false, ok, toast)).toBe(true);
    expect(ok).toHaveBeenCalledWith(expect.objectContaining({ id: 'spotify:album:1' }), true);
    expect(toast).toHaveBeenLastCalledWith('Added to your library');
    expect(await toggleAlbumSave(album('spotify:album:1'), true, ok, toast)).toBe(false);
    expect(toast).toHaveBeenLastCalledWith('Removed from your library');

    const bad = vi.fn().mockRejectedValue(new Error('403 Forbidden'));
    expect(await toggleAlbumSave(album('spotify:album:1'), false, bad, toast)).toBe(false);
    expect(toast).toHaveBeenLastCalledWith("Couldn't update your library: 403 Forbidden");
  });
});
