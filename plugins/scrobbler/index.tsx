import { PluginDefinition } from '../../types';
import { ScrobblerView } from './ScrobblerView';
import { ScrobblerSettings } from './ScrobblerSettings';
import { ScrobblerService } from './ScrobblerService';
import { PLUGIN_ID } from './runtime';

/** Scrobbles Navidrome and Spotify plays to ListenBrainz and/or Last.fm. Idle until a service is connected. */
const scrobblerPlugin: PluginDefinition = {
  id: PLUGIN_ID,
  label: 'Scrobbler',
  icon: 'share',
  view: ScrobblerView,
  settings: ScrobblerSettings,
  service: ScrobblerService,
};

export default scrobblerPlugin;
