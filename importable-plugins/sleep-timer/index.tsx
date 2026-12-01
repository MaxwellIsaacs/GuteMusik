import { registerPlugin } from '@gutemusik/sdk';
import { MoonStars } from '@phosphor-icons/react';
import { View } from './View';
import { Settings } from './Settings';
import { Service } from './Service';

registerPlugin({
  id: 'sleep-timer',
  label: 'Sleep Timer',
  icon: MoonStars,
  view: View,
  settings: Settings,
  service: Service,
});
