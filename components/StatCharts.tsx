import React from 'react';

// Small charts for Stats. No infinite animations.

// ─── Column Chart ─────────────────────────────────────────────
/** Vertical bars, one per value. `labels[i]` empty = no tick. `highlight` gets the full accent. */
export const ColumnChart: React.FC<{
  values: number[];
  labels: string[];
  titles?: string[];
  highlight?: number | null;
  height?: number;
  color?: string;
}> = ({ values, labels, titles, highlight = null, height = 112, color = '#a78bfa' }) => {
  const max = Math.max(...values, 1);
  return (
    <div>
      <div className="flex items-end gap-[3px]" style={{ height }}>
        {values.map((v, i) => (
          <div key={i} className="flex-1 h-full flex items-end" title={titles?.[i] ?? `${labels[i] || i}: ${v}`}>
            <div
              className="w-full rounded-[2px]"
              style={{
                height: v === 0 ? 2 : `${Math.max((v / max) * 100, 4)}%`,
                backgroundColor: v === 0 ? 'rgba(255,255,255,0.06)' : color,
                opacity: v === 0 ? 1 : i === highlight ? 1 : 0.35,
              }}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-[3px]">
        {labels.map((l, i) => (
          <span key={i} className={`flex-1 text-center text-[9px] font-mono uppercase tracking-wider ${i === highlight ? 'text-purple-300' : 'text-white/25'}`}>{l}</span>
        ))}
      </div>
    </div>
  );
};
