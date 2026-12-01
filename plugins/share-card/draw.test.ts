import { describe, it, expect } from 'vitest';
import { cardFileName, crumbText, drawCard, ellipsize, wrapLines, FORMATS } from './draw';

const m = (s: string) => s.length * 10;

describe('wrapLines', () => {
  it('wraps greedily', () => {
    expect(wrapLines('one two three four', 90, 3, m)).toEqual(['one two', 'three', 'four']);
  });
  it('ellipsizes the last line when text is left over', () => {
    expect(wrapLines('one two three four five', 90, 2, m)).toEqual(['one two', 'three…']);
  });
  it('cuts a single overlong word', () => {
    const [line] = wrapLines('Supercalifragilistic', 100, 1, m);
    expect(line.endsWith('…')).toBe(true);
    expect(m(line)).toBeLessThanOrEqual(100);
  });
  it('empty title gives no lines', () => expect(wrapLines('  ', 100, 2, m)).toEqual([]));
});

describe('text helpers', () => {
  it('ellipsize leaves short text alone', () => {
    expect(ellipsize('abc', 100, m)).toBe('abc');
    expect(ellipsize('abcdefghijkl', 50, m)).toBe('abcd…');
  });
  it('crumb is album · year, uppercase', () => {
    expect(crumbText({ title: 't', artists: 'a', album: 'Kid A', year: '2000' })).toBe('KID A · 2000');
    expect(crumbText({ title: 't', artists: 'a', album: 'Kid A' })).toBe('KID A');
  });
  it('file name is a slug with the format', () => {
    expect(cardFileName({ title: 'Everything In Its Right Place!', artists: '', album: '' }, 'square')).toBe('gutemusik-everything-in-its-right-place-1x1.png');
    expect(cardFileName({ title: '???', artists: '', album: '' }, 'portrait')).toBe('gutemusik-card-4x5.png');
  });
});

/** Records the calls drawCard makes; measureText is 10 px per char at any font. */
function fakeCtx() {
  const calls: { op: string; args: unknown[] }[] = [];
  const grad = { addColorStop: () => {} };
  const ctx: any = new Proxy({}, {
    get(target: any, prop: string) {
      if (prop in target) return target[prop];
      if (prop === 'measureText') return (s: string) => ({ width: s.length * 10 });
      if (prop === 'createLinearGradient') return () => grad;
      return (...args: unknown[]) => { calls.push({ op: prop, args }); };
    },
    set(target: any, prop: string, v: unknown) { target[prop] = v; return true; },
  });
  return { ctx, calls };
}

describe('drawCard', () => {
  const data = { title: 'Pyramid Song', artists: 'Radiohead', album: 'Amnesiac', year: '2001' };
  const texts = (calls: { op: string; args: unknown[] }[]) => calls.filter(c => c.op === 'fillText').map(c => c.args[0] as string);

  it('draws cover, title, artists, crumb glyphs and wordmark', () => {
    const { ctx, calls } = fakeCtx();
    drawCard(ctx, { format: 'portrait', data, cover: {} as CanvasImageSource, rgb: [40, 80, 200] });
    expect(calls.filter(c => c.op === 'drawImage')).toHaveLength(1);
    const t = texts(calls);
    expect(t).toContain('Pyramid Song');
    expect(t).toContain('Radiohead');
    expect(t).toContain('GuteMusik');
    expect(t.join('')).toContain('AMNESIAC · 2001');
    // Everything stays on the canvas.
    const ys = calls.filter(c => c.op === 'fillText').map(c => c.args[2] as number);
    expect(Math.max(...ys)).toBeLessThan(FORMATS.portrait.h);
  });

  it('type-only without a cover, square too', () => {
    const { ctx, calls } = fakeCtx();
    drawCard(ctx, { format: 'square', data, cover: null, rgb: null });
    expect(calls.some(c => c.op === 'drawImage')).toBe(false);
    expect(texts(calls)).toContain('Pyramid Song');
    const ys = calls.filter(c => c.op === 'fillText').map(c => c.args[2] as number);
    expect(Math.max(...ys)).toBeLessThan(FORMATS.square.h);
  });
});
