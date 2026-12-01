import { BookOpenText } from '@phosphor-icons/react';
import { PluginDefinition } from '../../types';
import { LinerNotesView } from './LinerNotesView';

/** Credits, release facts and the album's story for the playing track (MusicBrainz + Wikipedia). Read-only. */
const linerNotesPlugin: PluginDefinition = {
  id: 'liner-notes',
  label: 'Liner Notes',
  icon: BookOpenText,
  view: LinerNotesView,
};

export default linerNotesPlugin;
