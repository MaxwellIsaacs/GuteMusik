import React, { useMemo } from 'react';
import { useLibrary } from '../context/LibraryContext';
import { Track } from '../types';
import { artistLookup, trackCredits } from '../utils/trackArtists';

interface ArtistLinkProps {
  artistName: string;
  artistId?: string;
  onNavigate: (artistId: string) => void;
  className?: string;
}

export function ArtistLink({ artistName, artistId, onNavigate, className = '' }: ArtistLinkProps) {
  const { artists } = useLibrary();

  // Look up artist ID by name (case/accent-insensitive) if not provided
  const resolvedArtistId = useMemo(
    () => artistId || artistLookup(artists)(artistName),
    [artistId, artistName, artists],
  );

  // Don't make clickable if unknown artist or no ID found
  const isClickable = resolvedArtistId && artistName && artistName !== 'Unknown Artist';

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (resolvedArtistId) {
      onNavigate(resolvedArtistId);
    }
  };

  if (!isClickable) {
    return <span className={className}>{artistName}</span>;
  }

  return (
    <span
      onClick={handleClick}
      className={`cursor-pointer hover:underline hover:text-white transition-colors ${className}`}
    >
      {artistName}
    </span>
  );
}

interface TrackArtistsProps {
  track: Pick<Track, 'artist' | 'artistId' | 'artists'>;
  onNavigate: (artistId: string) => void;
  /** Applied to each name. */
  className?: string;
}

/** A track's artist line with every credited artist its own link: "Kanye West, Lil Pump". */
export function TrackArtists({ track, onNavigate, className }: TrackArtistsProps) {
  const { artists } = useLibrary();
  const { artist, artistId, artists: credits } = track;
  const parts = useMemo(
    () => trackCredits({ artist, artistId, artists: credits }, artistLookup(artists)),
    [artist, artistId, credits, artists],
  );
  return (
    <>
      {parts.map((p, i) => (
        <React.Fragment key={i}>
          {p.sep}
          <ArtistLink artistName={p.name} artistId={p.id} onNavigate={onNavigate} className={className} />
        </React.Fragment>
      ))}
    </>
  );
}
