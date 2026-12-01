import { PluginDefinition } from '../../types';
import { StatsView } from './StatsView';
import { PLUGIN_ID } from './data';

/** Listening stats from your scrobbles (Last.fm, or ListenBrainz). Read-only. */
const statsPlugin: PluginDefinition = {
  id: PLUGIN_ID,
  label: 'Stats',
  icon: 'equalizer',
  view: StatsView,
};

export default statsPlugin;
