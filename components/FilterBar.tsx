import React, { useEffect, useRef, useState } from 'react';

// Collection's header controls: an "All" pill, a "Filter" pill that reveals a
// row of option pills after a divider, closing on outside click.

const PRIMARY = 'px-6 py-2 rounded-full border text-xs font-bold uppercase transition-colors';
const PRIMARY_ON = 'border-white/20 bg-white text-black';
const PRIMARY_OFF = 'border-white/10 bg-transparent text-white/50 hover:text-white hover:border-white/40';
const OPTION = 'px-5 py-2 rounded-full text-xs font-bold uppercase transition-colors';
const OPTION_ON = 'bg-white text-black';
const OPTION_OFF = 'bg-white/10 text-white/70 hover:bg-white/20 hover:text-white';

interface OptionPillProps {
  active: boolean;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}

export const OptionPill: React.FC<OptionPillProps> = ({ active, onClick, className, children }) => (
  <button
    onClick={onClick}
    aria-pressed={active}
    className={`${OPTION}${className ? ` ${className}` : ''} ${active ? OPTION_ON : OPTION_OFF}`}
  >
    {children}
  </button>
);

interface FilterBarProps {
  allActive: boolean;
  onAll: () => void;
  filterActive: boolean;
  filterLabel: string;
  /** Option pills; call `close` after acting to fold the row back up. */
  options: (close: () => void) => React.ReactNode;
}

export const FilterBar: React.FC<FilterBarProps> = ({ allActive, onAll, filterActive, filterLabel, options }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Close the option row when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <div className="flex items-center gap-2" ref={ref}>
      <button
        onClick={() => { onAll(); setOpen(false); }}
        className={`${PRIMARY} ${allActive ? PRIMARY_ON : PRIMARY_OFF}`}
      >
        All
      </button>
      <button
        onClick={() => setOpen(!open)}
        className={`${PRIMARY} ${filterActive ? PRIMARY_ON : PRIMARY_OFF}`}
      >
        {filterLabel}
      </button>
      {open && (
        <>
          <div className="w-px h-6 bg-white/10 mx-1" />
          {options(() => setOpen(false))}
        </>
      )}
    </div>
  );
};
