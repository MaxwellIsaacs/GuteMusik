import React from 'react';
import { Palette } from '@phosphor-icons/react';
import { PluginDefinition } from '../../types';
import { CoverColorsView } from './CoverColorsView';

const PaletteIcon: React.FC<{ size: number; className?: string }> = ({ size, className }) => <Palette size={size} className={className} />;

/** Browse the merged library by cover colour. Reads covers in idle time; caches one colour per album. */
const coverColorsPlugin: PluginDefinition = {
  id: 'cover-colors',
  label: 'Colors',
  icon: PaletteIcon,
  view: CoverColorsView,
};

export default coverColorsPlugin;
