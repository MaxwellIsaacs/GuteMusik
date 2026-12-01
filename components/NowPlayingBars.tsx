import React from 'react';
import { useAudioProgress } from '../context/AudioContext';

// "Now playing" equaliser bars driven by the playback clock instead of a CSS
// animation. The old `animate-[bounce_1s_infinite]` x3 made WebKitGTK composite
// 60 frames/s for as long as a track played (measured: ~24% of a core across
// the two processes, window hidden or not). This re-renders on the 4 Hz
// progress notify only, as a composited scaleY, and stops with the ticks when the
// window is hidden. (The store notifies once per media second, so this is a
// 1 Hz pattern; the heights are a per-second pseudo-random walk.)
interface Props {
  className?: string;
  barClassName?: string;
}

const PHASES = [0.9, 1.3, 0.7];

export const NowPlayingBars: React.FC<Props> = ({ className = '', barClassName = 'bg-white' }) => {
  const { currentTime } = useAudioProgress();
  const t = Math.floor(currentTime);
  return (
    <span className={`flex gap-[3px] items-end h-4 ${className}`} aria-hidden>
      {PHASES.map((k, i) => (
        <span
          key={i}
          className={`w-[3px] h-full rounded-full origin-bottom ${barClassName}`}
          style={{ transform: `scaleY(${(0.35 + 0.65 * (Math.sin(t * k + i * 2.1) + 1) / 2).toFixed(3)})` }}
        />
      ))}
    </span>
  );
};
