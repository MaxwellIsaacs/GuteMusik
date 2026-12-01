import { PluginDefinition } from '../../types';
import { ShareCardView } from './ShareCardView';

/** A now-playing card image (4:5 or 1:1), drawn locally; copy or save as PNG. */
const shareCardPlugin: PluginDefinition = {
  id: 'share-card',
  label: 'Share Card',
  icon: 'share',
  view: ShareCardView,
};

export default shareCardPlugin;
