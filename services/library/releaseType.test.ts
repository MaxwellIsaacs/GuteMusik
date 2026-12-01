import { describe, expect, it } from 'vitest';
import { guessReleaseType, openSubsonicReleaseType, releaseSection, spotifyReleaseType } from './releaseType';

describe('releaseType', () => {
  it('guesses by track count: <=3 single, <=6 EP, else album; unknown count is an album', () => {
    expect([0, 1, 3, 4, 6, 7].map(guessReleaseType)).toEqual(['album', 'single', 'single', 'ep', 'ep', 'album']);
  });

  it('reads Spotify album_group before album_type, EPs from 4+ track singles', () => {
    expect(spotifyReleaseType({ album_group: 'appears_on', album_type: 'single', total_tracks: 1 })).toBe('appears_on');
    expect(spotifyReleaseType({ album_group: 'single', album_type: 'single', total_tracks: 3 })).toBe('single');
    expect(spotifyReleaseType({ album_group: 'single', album_type: 'single', total_tracks: 4 })).toBe('ep');
    expect(spotifyReleaseType({ album_type: 'compilation' })).toBe('compilation');
    expect(spotifyReleaseType({ album_type: 'album' })).toBe('album');
    expect(spotifyReleaseType({})).toBeUndefined();
  });

  it('reads OpenSubsonic releaseTypes case-insensitively; Compilation wins', () => {
    expect(openSubsonicReleaseType(['single'])).toBe('single');
    expect(openSubsonicReleaseType(['Album', 'Compilation'])).toBe('compilation');
    expect(openSubsonicReleaseType(['Album'], true)).toBe('compilation');
    expect(openSubsonicReleaseType(['Live'])).toBeUndefined();
    expect(openSubsonicReleaseType(undefined)).toBeUndefined();
  });

  it('sections: compilations with albums, singles with EPs, unlabelled by track count', () => {
    expect(releaseSection({ releaseType: 'compilation', trackCount: 2 })).toBe('albums');
    expect(releaseSection({ releaseType: 'ep', trackCount: 12 })).toBe('singles');
    expect(releaseSection({ releaseType: 'appears_on', trackCount: 12 })).toBe('appears_on');
    expect(releaseSection({ trackCount: 2 })).toBe('singles');
    expect(releaseSection({ trackCount: 11 })).toBe('albums');
  });
});
