// The slice of the MusicBrainz WS2 JSON shapes Liner Notes reads.
// https://musicbrainz.org/doc/MusicBrainz_API (search, lookup, relationships)

export interface MbArtistRef { id: string; name: string; 'sort-name'?: string; disambiguation?: string }

export interface MbArtistCredit { name: string; joinphrase?: string; artist: MbArtistRef }

export interface MbRelation {
  type: string;
  'type-id'?: string;
  direction?: 'forward' | 'backward';
  'target-type'?: 'artist' | 'work' | 'recording' | 'release' | 'release_group' | 'url' | 'label' | string;
  attributes?: string[];
  'target-credit'?: string;
  artist?: MbArtistRef;
  work?: MbWork;
  recording?: MbRecording;
  url?: { id?: string; resource: string };
}

export interface MbWork { id: string; title: string; relations?: MbRelation[] }

export interface MbReleaseGroup {
  id: string;
  title: string;
  'primary-type'?: string | null;
  'secondary-types'?: string[];
  'first-release-date'?: string;
  relations?: MbRelation[];
}

export interface MbLabelInfo { 'catalog-number'?: string | null; label?: { id: string; name: string } | null }

export interface MbRelease {
  id: string;
  title: string;
  status?: string | null;
  date?: string;
  country?: string | null;
  barcode?: string | null;
  'label-info'?: MbLabelInfo[];
  'release-group'?: MbReleaseGroup;
  'artist-credit'?: MbArtistCredit[];
  media?: { format?: string | null; 'track-count'?: number }[];
  relations?: MbRelation[];
}

export interface MbRecording {
  id: string;
  title: string;
  score?: number;
  length?: number | null;
  disambiguation?: string;
  'artist-credit'?: MbArtistCredit[];
  'first-release-date'?: string;
  releases?: MbRelease[];
  relations?: MbRelation[];
}

export interface MbRecordingSearch { recordings?: MbRecording[] }

export interface MbArtist { id: string; name: string; relations?: MbRelation[] }

/** "A feat. B & C" from an artist-credit array. */
export function creditString(credit: MbArtistCredit[] | undefined): string {
  return (credit ?? []).map(c => c.name + (c.joinphrase ?? '')).join('').trim();
}
