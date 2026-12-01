import { describe, expect, it } from 'vitest';
import { parseSpotifyUri, sourceOfId, spotifyUri } from './ids';

describe('sourceOfId', () => {
  it('routes spotify: prefixed ids to spotify', () => {
    expect(sourceOfId('spotify:track:abc')).toBe('spotify');
    expect(sourceOfId('spotify:album:abc')).toBe('spotify');
  });
  it('routes everything else to navidrome', () => {
    expect(sourceOfId('al-123')).toBe('navidrome');
    expect(sourceOfId('')).toBe('navidrome');
    expect(sourceOfId('Spotify-ish')).toBe('navidrome');
  });
});

describe('parseSpotifyUri', () => {
  it('parses the four kinds', () => {
    for (const kind of ['track', 'album', 'artist', 'playlist'] as const) {
      expect(parseSpotifyUri(`spotify:${kind}:4uLU6hMCjMI75M1A2tKUQC`)).toEqual({ kind, id: '4uLU6hMCjMI75M1A2tKUQC' });
    }
  });
  it('rejects non-spotify and malformed uris', () => {
    expect(parseSpotifyUri('al-123')).toBeNull();
    expect(parseSpotifyUri('spotify:show:abc')).toBeNull();
    expect(parseSpotifyUri('spotify:track:')).toBeNull();
    expect(parseSpotifyUri('spotify:track')).toBeNull();
  });
  it('round-trips with spotifyUri', () => {
    const uri = spotifyUri('album', 'xyz');
    expect(uri).toBe('spotify:album:xyz');
    expect(parseSpotifyUri(uri)).toEqual({ kind: 'album', id: 'xyz' });
  });
});
