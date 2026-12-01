// Progress that sweeps like a Rolex instead of ticking.
//
// One linear animation runs from the current position to the end of the
// track, timed to the track's remaining duration (Web Animations API, a
// composited transform). Position updates from the engine (~1/s) only check
// it: while the real position stays within DRIFT_S of where the sweep says it
// is, nothing changes; on a seek, track change, pause, drag, or drift past
// the tolerance, the sweep is re-anchored at the real position. Hidden window:
// the sweep is cancelled (nothing animates off-screen) and re-anchored on
// focus from the replayed position.

import { RefObject, useEffect, useRef } from 'react';
import { useAudio, useAudioProgress } from '../context/AudioContext';
import { onWindowHidden, isWindowHidden } from './windowHidden';

// policy: how far the sweep may drift from the reported position before it
// re-anchors. Under a frame's worth of bar at typical widths; above the ~0.25 s
// jitter of the engine's position reports.
export const DRIFT_S = 0.4;

export interface SweepAnchor { pos: number; at: number }

export type SweepDecision =
  | { kind: 'snap'; p: number }
  | { kind: 'keep' }
  | { kind: 'restart'; from: number; durationMs: number };

/** What to do with the sweep for a new position report (pure; tested). */
export function decideSweep(
  currentTime: number,
  duration: number,
  sweeping: boolean,
  anchor: SweepAnchor | null,
  now: number,
): SweepDecision {
  if (duration <= 0) return { kind: 'snap', p: 0 };
  const p = Math.min(1, Math.max(0, currentTime / duration));
  if (!sweeping) return { kind: 'snap', p };
  if (anchor) {
    const expected = anchor.pos + (now - anchor.at) / 1000;
    if (Math.abs(currentTime - expected) <= DRIFT_S) return { kind: 'keep' };
  }
  const remaining = Math.max(0, duration - currentTime);
  if (remaining <= 0) return { kind: 'snap', p: 1 };
  return { kind: 'restart', from: p, durationMs: remaining * 1000 };
}

export interface SweepPart {
  ref: RefObject<HTMLElement | null>;
  /** CSS transform for a 0..1 position. */
  transform: (p: number) => string;
}

export function useProgressSweep(parts: SweepPart[], dragging: boolean): void {
  const { currentTime, duration } = useAudioProgress();
  const { state } = useAudio();
  const anchor = useRef<SweepAnchor | null>(null);
  const anims = useRef<Animation[]>([]);
  const partsRef = useRef(parts);
  partsRef.current = parts;

  const cancel = () => { anims.current.forEach(a => a.cancel()); anims.current = []; };
  const setStatic = (p: number) => {
    partsRef.current.forEach(({ ref, transform }) => { if (ref.current) ref.current.style.transform = transform(p); });
  };

  useEffect(() => {
    const sweeping = state.isPlaying && !dragging && !isWindowHidden();
    const d = decideSweep(currentTime, duration, sweeping, anchor.current, performance.now());
    if (d.kind === 'keep') return;
    cancel();
    if (d.kind === 'snap') {
      anchor.current = null;
      setStatic(d.p);
      return;
    }
    anchor.current = { pos: currentTime, at: performance.now() };
    setStatic(d.from);
    anims.current = partsRef.current.flatMap(({ ref, transform }) => {
      const el = ref.current;
      if (!el || typeof el.animate !== 'function') return [];
      return [el.animate(
        [{ transform: transform(d.from) }, { transform: transform(1) }],
        { duration: d.durationMs, easing: 'linear', fill: 'forwards' },
      )];
    });
  }, [currentTime, duration, state.isPlaying, dragging]);

  // Hidden: stop animating; the progress store replays the latest position on
  // focus, which re-anchors through the effect above.
  useEffect(() => onWindowHidden(hidden => {
    if (hidden) {
      cancel();
      anchor.current = null;
    }
  }), []);

  useEffect(() => cancel, []);
}
