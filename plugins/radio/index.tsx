import { Radio } from '@phosphor-icons/react';
import React from 'react';
import { PluginDefinition } from '../../types';
import { RadioView } from './RadioView';
import { RadioService } from './RadioService';
import { PLUGIN_ID } from './runtime';

const RadioIcon: React.FC<{ size: number; className?: string }> = ({ size, className }) => <Radio size={size} className={className} />;

/** "Start a station from anything": Last.fm similarity (or library tags) resolved against both libraries. */
const radioPlugin: PluginDefinition = {
  id: PLUGIN_ID,
  label: 'Radio',
  icon: RadioIcon,
  view: RadioView,
  service: RadioService,
};

export default radioPlugin;
