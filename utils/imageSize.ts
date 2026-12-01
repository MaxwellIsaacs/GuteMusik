// Right-sized cover URLs per slot. Both sources store one URL per item (the
// Rust snapshot keeps Spotify's largest image and Navidrome at size=300); the
// webview picks the smallest variant that still covers the slot at the current
// devicePixelRatio, so a 48 px row thumbnail does not decode a 640 px JPEG.
//
// Spotify: the image id prefix encodes the size (CDN serves fixed variants).
//   albums   ab67616d0000b273 = 640, ab67616d00001e02 = 300, ab67616d00004851 = 64
//   artists  ab6761610000e5eb = 640, ab676161000051748 = 320, ab6761610000f178 = 160
// Navidrome: getCoverArt?size=N resizes server-side (cached there after first hit).

const SPOTIFY_ALBUM: Array<[number, string]> = [[64, 'ab67616d00004851'], [300, 'ab67616d00001e02'], [640, 'ab67616d0000b273']];
const SPOTIFY_ARTIST: Array<[number, string]> = [[160, 'ab6761610000f178'], [320, 'ab676161000051748'], [640, 'ab6761610000e5eb']];
// policy: Navidrome sizes are bucketed so the server caches a handful of variants, not one per slot.
const NAVIDROME_SIZES = [64, 96, 160, 300, 600];

function pick(sizes: number[], need: number): number {
  for (const s of sizes) if (s >= need) return s;
  return sizes[sizes.length - 1];
}

/** URL of `url` resized for a `px`-wide slot at the current DPR (unchanged for unknown hosts). */
export function coverAt(url: string | undefined, px: number, dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1): string {
  if (!url) return '';
  const need = Math.ceil(px * dpr);
  if (url.startsWith('https://i.scdn.co/image/')) {
    const id = url.slice('https://i.scdn.co/image/'.length);
    for (const table of [SPOTIFY_ALBUM, SPOTIFY_ARTIST]) {
      const cur = table.find(([, prefix]) => id.startsWith(prefix));
      if (!cur) continue;
      const target = table.find(([size]) => size >= need) ?? table[table.length - 1];
      return `https://i.scdn.co/image/${target[1]}${id.slice(cur[1].length)}`;
    }
    return url;
  }
  if (url.includes('/rest/getCoverArt')) {
    const size = pick(NAVIDROME_SIZES, need);
    return url.replace(/([?&])size=\d+/, `$1size=${size}`);
  }
  return url;
}
