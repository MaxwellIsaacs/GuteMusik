import { PluginDefinition } from '../types';
import downloader from './downloader';
import spotify from './spotify';
import terminal from './terminal';
import linerNotes from './liner-notes';
import stats from './stats';
import crateDigger from './crate-digger';
import coverColors from './cover-colors';
import shareCard from './share-card';
import scrobbler from './scrobbler';
import radio from './radio';

// Frontend-only built-ins: they need nothing beyond the commands every build
// ships, so they are always included (and on until the user disables them in
// Settings → Plugins, which App keeps in its disabled-plugins list).
const frontendPlugins: PluginDefinition[] = [
  stats,
  linerNotes,
  crateDigger,
  coverColors,
  shareCard,
  scrobbler,
  radio,
];

// Built-ins that depend on optional Rust features (downloader, terminal) or are
// still experimental (Spotify export). Set VITE_ENABLE_PLUGINS=true to include them.
const gatedPlugins: PluginDefinition[] = [
  downloader,
  spotify,
  terminal,
];

// User-imported plugins are always available regardless of this flag.
export const builtinPlugins: PluginDefinition[] = [
  ...frontendPlugins,
  ...(import.meta.env.VITE_ENABLE_PLUGINS === 'true' ? gatedPlugins : []),
];

export default builtinPlugins;
