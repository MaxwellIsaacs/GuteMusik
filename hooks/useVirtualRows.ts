import { useEffect, useState, RefObject } from 'react';

// policy: rows rendered above/below the viewport so fast scrolling never shows a blank band.
const BUFFER_ROWS = 8;

export interface VirtualWindow {
  /** First and one-past-last row index to render. */
  start: number;
  end: number;
  /** Height of the spacer above the rendered rows and the total list height. */
  topPad: number;
  totalHeight: number;
}

/** Pure window computation (exported for tests). */
export function computeWindow(
  count: number,
  rowHeight: number,
  listTop: number,      // list's top edge relative to the scroll viewport's top (negative once scrolled past)
  viewportHeight: number,
  buffer = BUFFER_ROWS,
): VirtualWindow {
  if (count === 0 || rowHeight <= 0) return { start: 0, end: 0, topPad: 0, totalHeight: 0 };
  const firstVisible = Math.floor(Math.max(0, -listTop) / rowHeight);
  const visibleRows = Math.ceil(viewportHeight / rowHeight) + 1;
  const start = Math.max(0, firstVisible - buffer);
  const end = Math.min(count, firstVisible + visibleRows + buffer);
  return { start, end, topPad: start * rowHeight, totalHeight: count * rowHeight };
}

/**
 * Windowed rendering for a fixed-row-height list that lives inside a larger
 * scroll container (`scrollRef`). `listRef` is the list's own element; its
 * offset from the viewport is measured on scroll/resize so the list can sit
 * below other content (headers, grids).
 */
export function useVirtualRows(
  count: number,
  rowHeight: number,
  scrollRef: RefObject<HTMLElement | null> | undefined,
  listRef: RefObject<HTMLElement | null>,
): VirtualWindow {
  const [win, setWin] = useState<VirtualWindow>(() => computeWindow(count, rowHeight, 0, 800));

  useEffect(() => {
    const scrollEl = scrollRef?.current;
    let raf: number | null = null;
    const update = () => {
      raf = null;
      const listEl = listRef.current;
      const viewportH = scrollEl?.clientHeight ?? window.innerHeight;
      let listTop = 0;
      if (listEl) {
        const scrollTop = scrollEl ? scrollEl.getBoundingClientRect().top : 0;
        listTop = listEl.getBoundingClientRect().top - scrollTop;
      }
      setWin(w => {
        const next = computeWindow(count, rowHeight, listTop, viewportH);
        return next.start === w.start && next.end === w.end && next.totalHeight === w.totalHeight ? w : next;
      });
    };
    const schedule = () => { if (raf === null) raf = requestAnimationFrame(update); };
    update();
    const target: EventTarget = scrollEl ?? window;
    target.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      target.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [count, rowHeight, scrollRef, listRef]);

  return win;
}
