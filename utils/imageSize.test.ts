import { describe, expect, it } from 'vitest';
import { coverAt } from './imageSize';

const SP = 'https://i.scdn.co/image/ab67616d0000b273b6d544387b04e1d1a5f7926c';
const ND = 'http://host:4533/rest/getCoverArt?u=x&p=enc%3A00&v=1.16.1&c=Lumina&f=json&id=al-1&size=300';

describe('coverAt', () => {
  it('picks the smallest Spotify album variant that covers the slot at the given DPR', () => {
    expect(coverAt(SP, 48, 1)).toBe('https://i.scdn.co/image/ab67616d00004851b6d544387b04e1d1a5f7926c');
    expect(coverAt(SP, 48, 2)).toBe('https://i.scdn.co/image/ab67616d00001e02b6d544387b04e1d1a5f7926c');
    expect(coverAt(SP, 180, 2)).toBe(SP);
    expect(coverAt(SP, 2000, 1)).toBe(SP);
  });
  it('maps Spotify artist ids across their own variant table', () => {
    const a = 'https://i.scdn.co/image/ab6761610000e5ebee0456d8afc4c63dff458587';
    expect(coverAt(a, 100, 1)).toBe('https://i.scdn.co/image/ab6761610000f178ee0456d8afc4c63dff458587');
    expect(coverAt(a, 300, 1)).toBe('https://i.scdn.co/image/ab676161000051748ee0456d8afc4c63dff458587');
  });
  it('buckets Navidrome sizes so the server caches few variants', () => {
    expect(coverAt(ND, 48, 1)).toContain('size=64');
    expect(coverAt(ND, 48, 2)).toContain('size=96');
    expect(coverAt(ND, 180, 1)).toContain('size=300');
    expect(coverAt(ND, 384, 2)).toContain('size=600');
    expect(coverAt(ND, 180, 1).split('size=').length).toBe(2);
  });
  it('is deterministic (same slot -> same URL, so the webview cache hits)', () => {
    expect(coverAt(ND, 180, 1)).toBe(coverAt(ND, 180, 1));
  });
  it('leaves unknown hosts and empty values alone', () => {
    expect(coverAt('https://example.com/x.jpg', 48)).toBe('https://example.com/x.jpg');
    expect(coverAt(undefined, 48)).toBe('');
  });
});
