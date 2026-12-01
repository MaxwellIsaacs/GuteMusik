import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { signature, signedParams, scrobbleParams, authUrl } from './lastfm';
import { listensBody, nowPlayingBody } from './listenbrainz';

const md5 = (s: string) => createHash('md5').update(s, 'utf8').digest('hex');

describe('Last.fm signing', () => {
  it('sorts params, concatenates name+value, appends the secret, skips format/callback', () => {
    const sig = signature({ token: 't', method: 'auth.getSession', api_key: 'k', format: 'json', callback: 'x' }, 's');
    expect(sig).toBe(md5('api_keykmethodauth.getSessiontokents'));
  });

  it('sorts indexed scrobble params by ASCII name', () => {
    const p = scrobbleParams([
      { key: '1', artist: 'Björk', track: 'Jóga', album: 'Homogenic', durationSec: 305, timestamp: 100, source: 'navidrome', trackId: 'x' },
      { key: '2', artist: 'B', track: 'T', album: '', durationSec: 0, timestamp: 200, source: 'spotify', trackId: 'y' },
    ], 'sk');
    expect(p).toMatchObject({ 'artist[0]': 'Björk', 'timestamp[1]': '200', 'duration[0]': '305' });
    expect(p['album[1]']).toBeUndefined();
    const signed = signedParams(p, { apiKey: 'k', secret: 's' });
    const expected = Object.keys({ ...p, api_key: 'k' }).sort().map(k => k + ({ ...p, api_key: 'k' } as any)[k]).join('') + 's';
    expect(signed.api_sig).toBe(md5(expected));
    expect(signed.format).toBe('json');
  });

  it('builds the auth page URL', () => {
    expect(authUrl('abc', 'tok en')).toBe('https://www.last.fm/api/auth/?api_key=abc&token=tok%20en');
  });
});

describe('ListenBrainz payloads', () => {
  it('playing_now has no timestamp; single vs import by batch size', () => {
    const np = nowPlayingBody({ trackId: 'n1', title: 'T', artist: 'A', album: 'B', durationSec: 200, source: 'navidrome' });
    expect(np.listen_type).toBe('playing_now');
    expect(np.payload[0]).not.toHaveProperty('listened_at');
    const item = { key: 'k', artist: 'A', track: 'T', album: '', durationSec: 0, timestamp: 5, source: 'navidrome' as const, trackId: 'n1' };
    expect(listensBody([item]).listen_type).toBe('single');
    expect(listensBody([item, { ...item, key: 'k2' }]).listen_type).toBe('import');
    expect(listensBody([item]).payload[0].track_metadata).not.toHaveProperty('release_name');
  });
});
