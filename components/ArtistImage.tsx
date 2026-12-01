import React, { useEffect, useState } from 'react';
import { useArtistImage, ARTIST_PLACEHOLDER } from '../hooks/useArtistImage';

/** A real photo URL from the source (Navidrome artist image, Spotify artist image), or undefined for placeholders. */
export function sourcePhoto(url: string | undefined): string | undefined {
  return url && !url.startsWith('data:') ? url : undefined;
}

interface ArtistImageProps {
  artistName: string;
  /** The source's own artist photo. Used first; the name-based lookup only runs without it or if it fails. */
  src?: string;
  className?: string;
  style?: React.CSSProperties;
  alt?: string;
  fallbackSrc?: string;
}

/**
 * Artist photo: the source's own image when it has one, else the metadata
 * aggregator's name lookup, else a placeholder.
 */
export const ArtistImage: React.FC<ArtistImageProps> = ({
  artistName,
  src,
  className = '',
  style,
  alt,
  fallbackSrc,
}) => {
  const photo = sourcePhoto(src);
  const [photoFailed, setPhotoFailed] = useState(false);
  useEffect(() => setPhotoFailed(false), [photo]);
  const usePhoto = !!photo && !photoFailed;
  const { imageUrl, isLoading } = useArtistImage(usePhoto ? undefined : artistName);

  const handleError = (e: React.SyntheticEvent<HTMLImageElement>) => {
    if (usePhoto) { setPhotoFailed(true); return; }
    const img = e.target as HTMLImageElement;
    img.src = fallbackSrc || ARTIST_PLACEHOLDER;
  };

  return (
    <img
      src={usePhoto ? photo : imageUrl}
      alt={alt || artistName}
      className={`${className} ${!usePhoto && isLoading ? 'animate-pulse' : ''}`}
      style={style}
      onError={handleError}
      loading="lazy"
      decoding="async"
    />
  );
};
