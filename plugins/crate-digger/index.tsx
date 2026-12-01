import { PluginDefinition } from '../../types';
import { CrateDiggerView } from './CrateDiggerView';

/** A weekly crate of deep cuts from your own play counts. Writes only a Navidrome playlist, on request. */
const crateDiggerPlugin: PluginDefinition = {
  id: 'crate-digger',
  label: 'Crate Digger',
  icon: 'album',
  view: CrateDiggerView,
};

export default crateDiggerPlugin;
