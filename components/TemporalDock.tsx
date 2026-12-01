import React from 'react';

// ─── Dock rail — pure CSS dock bulge via :has() (.year-dock in index.css) ───
// Collection passes years; the Artists index passes letters.
interface TemporalDockProps {
  items: string[];
  /** Item for the section currently under the viewport. */
  active: string | null;
  /** Item the view is filtered to (bold white). */
  selected?: string | null;
  onItemClick: (item: string) => void;
  onItemDoubleClick?: (item: string) => void;
  label?: string;
}

export const TemporalDock: React.FC<TemporalDockProps> = ({ items, active, selected = null, onItemClick, onItemDoubleClick, label }) => {
  const availH = typeof window !== 'undefined' ? window.innerHeight - 160 : 600;
  // Scale font so all items fit: 12px ideal, shrinks to 7px for huge lists
  const fontSize = Math.min(12, Math.max(7, availH / items.length - 1));

  return (
    <nav className="year-dock flex flex-col items-end" aria-label={label}>
      {items.map((item) => {
        const isActive = active === item;
        const isFiltered = selected === item;

        return (
          <button
            key={item}
            onClick={() => onItemClick(item)}
            onDoubleClick={onItemDoubleClick ? () => onItemDoubleClick(item) : undefined}
            className={`
              font-mono leading-none text-right
              ${isFiltered ? 'text-white font-bold' : isActive ? 'text-white/80' : 'text-white/20'}
            `}
            style={{ fontSize: `${fontSize}px`, paddingBlock: `${Math.max(0, (fontSize - 8) * 0.3)}px` }}
          >
            {item}
          </button>
        );
      })}
    </nav>
  );
};

/** Collection's rail column: sticky, flush right, hangs into the view's right padding. */
export const DockColumn: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="w-10 shrink-0 -mr-10">
    <div className="sticky top-20 bottom-20 max-h-[calc(100vh-10rem)] flex flex-col justify-center items-end z-30">
      {children}
    </div>
  </div>
);
