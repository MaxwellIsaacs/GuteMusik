import React from 'react';
import { Playlist } from '../types';
import { SourceDot } from './SourceDot';
import { PLACEHOLDER_COVER } from '../utils/placeholders';
import { coverAt } from '../utils/imageSize';

/** Source mark for a playlist: GuteMusik (mixed) playlists get two dots, others their source logo. */
export const PlaylistMark: React.FC<{ playlist: Playlist; className?: string }> = ({ playlist, className = '' }) => {
  if (!playlist.local) return <SourceDot source={playlist.source} className={className} />;
  return (
    <span className={`inline-flex items-center gap-[3px] ${className}`} title="GuteMusik playlist (Navidrome + Spotify)" aria-label="GuteMusik playlist">
      <span className="w-[5px] h-[5px] rounded-full bg-white/60" />
      <span className="w-[5px] h-[5px] rounded-full bg-purple-400" />
    </span>
  );
};

const onImgError = (e: React.SyntheticEvent<HTMLImageElement>) => { e.currentTarget.src = PLACEHOLDER_COVER; };

/** Playlist artwork: a 2x2 mosaic when four track covers are known, else the single cover. */
export const PlaylistCover: React.FC<{ playlist: Playlist; size: number; className?: string; imgClassName?: string }> = ({
  playlist, size, className = '', imgClassName = '',
}) => {
  const covers = playlist.covers ?? [];
  if (covers.length >= 4) {
    const half = Math.ceil(size / 2);
    return (
      <div className={`grid grid-cols-2 grid-rows-2 w-full h-full ${className}`}>
        {covers.slice(0, 4).map((c, i) => (
          <img key={i} src={coverAt(c, half)} alt="" loading="lazy" decoding="async" className={`w-full h-full object-cover ${imgClassName}`} onError={onImgError} />
        ))}
      </div>
    );
  }
  const src = covers[0] ?? playlist.cover;
  return (
    <img
      src={src ? coverAt(src, size) : PLACEHOLDER_COVER}
      alt={playlist.title}
      loading="lazy"
      decoding="async"
      className={`w-full h-full object-cover ${className} ${imgClassName}`}
      onError={onImgError}
    />
  );
};
