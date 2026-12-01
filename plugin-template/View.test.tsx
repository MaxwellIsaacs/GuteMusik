import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { withPluginAPI } from '@gutemusik/sdk/testing';
import type { Track } from '@gutemusik/sdk';
import { View } from './View';
import { addBookmark, formatTime } from './bookmarks';

const track: Track = { id: 't1', title: 'Karma Police', artist: 'Radiohead', album: 'OK Computer', duration: '4:24', bitrate: '', format: '', liked: false };

describe('my-plugin', () => {
  it('renders the idle state with nothing playing', () => {
    expect(renderToStaticMarkup(withPluginAPI(<View />))).toContain('Nothing playing.');
  });

  it('shows the playing track and stored bookmarks', () => {
    const stored = addBookmark([], track, 83.6);
    const html = renderToStaticMarkup(withPluginAPI(<View />, {
      audio: { state: { currentTrack: track, currentTime: 12 } },
      storage: { get: () => stored as never },
    }));
    expect(html).toContain('Karma Police · Radiohead · 0:12');
    expect(html).toContain('1:23');
  });

  it('keeps one bookmark per track and second, newest first', () => {
    const once = addBookmark([], track, 10.2);
    const twice = addBookmark(once, track, 10.9);
    expect(twice).toHaveLength(1);
    expect(addBookmark(twice, { ...track, id: 't2' }, 5)[0].trackId).toBe('t2');
    expect(formatTime(83)).toBe('1:23');
  });
});
