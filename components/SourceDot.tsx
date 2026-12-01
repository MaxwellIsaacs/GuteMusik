import React from 'react';
import { HardDrives, SpotifyLogo } from '@phosphor-icons/react';
import { SourceId, SourceRef } from '../types';

const LABEL: Record<SourceId, string> = { navidrome: 'Navidrome', spotify: 'Spotify' };
const ORDER: SourceId[] = ['navidrome', 'spotify'];

/** Small monochrome source mark(s): Spotify logo, Navidrome drive. Renders nothing without a source. */
export const SourceDot: React.FC<{ source?: SourceId; alternates?: SourceRef[]; className?: string }> = ({
  source,
  alternates,
  className = '',
}) => {
  if (!source) return null;
  const present = new Set<SourceId>([source, ...(alternates ?? []).map(a => a.source)]);
  const sources = ORDER.filter(s => present.has(s));
  const title = sources.map(s => LABEL[s]).join(' + ');
  return (
    <span className={`inline-flex items-center gap-1 text-current opacity-60 ${className}`} title={title} aria-label={title}>
      {sources.map(s =>
        s === 'spotify'
          ? <SpotifyLogo key={s} size={12} weight="fill" />
          : <HardDrives key={s} size={12} weight="light" />,
      )}
    </span>
  );
};

export default SourceDot;
