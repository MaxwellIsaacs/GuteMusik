// A hue ring (conic gradient) around a saturation × lightness pad.
// Pointer: drag on the ring for hue, on the pad for saturation/lightness.
// Keyboard: both are sliders; arrows step (Shift for bigger steps), Page keys jump.

import React, { useRef } from 'react';
import { HSL, clamp01, hueFromPoint, pointOnRing, wrapHue } from '../../utils/coverColor';

const RING = 20;
const HUE_STOPS = Array.from({ length: 13 }, (_, i) => `hsl(${i * 30} 80% 55%)`).join(', ');
const RING_MASK = `radial-gradient(farthest-side, transparent calc(100% - ${RING}px), #000 calc(100% - ${RING - 1}px))`;

const css = ({ h, s, l }: HSL) => `hsl(${h.toFixed(1)} ${(s * 100).toFixed(1)}% ${(l * 100).toFixed(1)}%)`;

interface Props {
  value: HSL;
  onChange: (next: HSL) => void;
  /** Hue name for screen readers, e.g. "Violet". */
  hueLabel?: string;
  size?: number;
}

export const ColorWheel: React.FC<Props> = ({ value, onChange, hueLabel, size = 232 }) => {
  const ringRef = useRef<HTMLDivElement>(null);
  const padRef = useRef<HTMLDivElement>(null);
  const r = size / 2;
  const inner = r - RING - 8;
  const side = Math.floor(inner * Math.SQRT2);
  const knob = pointOnRing(value.h, r - RING / 2);

  const hueAt = (e: React.PointerEvent) => {
    const box = ringRef.current!.getBoundingClientRect();
    return hueFromPoint(e.clientX - (box.left + box.width / 2), e.clientY - (box.top + box.height / 2));
  };
  const slAt = (e: React.PointerEvent) => {
    const box = padRef.current!.getBoundingClientRect();
    return { s: clamp01((e.clientX - box.left) / box.width), l: 1 - clamp01((e.clientY - box.top) / box.height) };
  };

  const ringDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = ringRef.current!.getBoundingClientRect();
    const d = Math.hypot(e.clientX - (box.left + box.width / 2), e.clientY - (box.top + box.height / 2));
    if (d < r - RING - 2) return; // inside the ring but off the pad
    e.currentTarget.setPointerCapture(e.pointerId);
    (e.currentTarget.querySelector('[data-knob]') as HTMLElement | null)?.focus();
    onChange({ ...value, h: hueAt(e) });
  };
  const ringMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) onChange({ ...value, h: hueAt(e) });
  };
  const padDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    onChange({ ...value, ...slAt(e) });
  };
  const padMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) onChange({ ...value, ...slAt(e) });
  };

  const hueKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 30 : 5;
    const by: Record<string, number> = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: 30, PageDown: -30 };
    if (e.key === 'Home') onChange({ ...value, h: 0 });
    else if (e.key in by) onChange({ ...value, h: wrapHue(Math.round(value.h + by[e.key])) });
    else return;
    e.preventDefault();
  };
  const padKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.2 : 0.05;
    const ds: Record<string, number> = { ArrowRight: step, ArrowLeft: -step };
    const dl: Record<string, number> = { ArrowUp: step, ArrowDown: -step, PageUp: 0.2, PageDown: -0.2 };
    if (e.key in ds) onChange({ ...value, s: clamp01(value.s + ds[e.key]) });
    else if (e.key in dl) onChange({ ...value, l: clamp01(value.l + dl[e.key]) });
    else return;
    e.preventDefault();
  };

  const pure = `hsl(${value.h.toFixed(1)} 100% 50%)`;
  const grey = `hsl(${value.h.toFixed(1)} 0% 50%)`;

  return (
    <div className="relative flex-shrink-0 select-none touch-none" style={{ width: size, height: size }}>
      <div ref={ringRef} onPointerDown={ringDown} onPointerMove={ringMove} className="absolute inset-0 cursor-pointer">
        <div className="absolute inset-0 rounded-full"
          style={{ background: `conic-gradient(${HUE_STOPS})`, WebkitMaskImage: RING_MASK, maskImage: RING_MASK }} />
        <div
          data-knob role="slider" tabIndex={0} aria-label="Hue" aria-valuemin={0} aria-valuemax={359}
          aria-valuenow={Math.round(value.h)} aria-valuetext={`${Math.round(value.h)} degrees${hueLabel ? `, ${hueLabel}` : ''}`}
          onKeyDown={hueKey}
          className="absolute h-[18px] w-[18px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.5)] outline-none focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
          style={{ left: r + knob.x, top: r + knob.y, background: `hsl(${value.h.toFixed(1)} 80% 55%)` }}
        />
      </div>
      <div
        ref={padRef} role="slider" tabIndex={0} aria-label="Saturation and lightness"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value.s * 100)}
        aria-valuetext={`Saturation ${Math.round(value.s * 100)} percent, lightness ${Math.round(value.l * 100)} percent`}
        onPointerDown={padDown} onPointerMove={padMove} onKeyDown={padKey}
        className="absolute cursor-crosshair rounded-md outline-none focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
        style={{
          width: side, height: side, left: r - side / 2, top: r - side / 2,
          background: `linear-gradient(to bottom, #fff, rgba(255,255,255,0) 50%, rgba(0,0,0,0) 50%, #000), linear-gradient(to right, ${grey}, ${pure})`,
        }}
      >
        <div className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.5)]"
          style={{ left: value.s * side, top: (1 - value.l) * side, background: css(value) }} />
      </div>
    </div>
  );
};

export default ColorWheel;
