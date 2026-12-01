// Entry point. Runs once when GuteMusik loads the plugin: register, nothing else.
import { registerPlugin } from '@gutemusik/sdk';
import { View } from './View';

registerPlugin({
  id: 'my-plugin',      // must equal manifest.json "id"
  label: 'My Plugin',   // sidebar label
  icon: 'star',         // a ChromeIcon name (public/32x32/*.png) or a component ({ size, className })
  view: View,           // the page; optional: settings, service (see PLUGINS.md)
});
