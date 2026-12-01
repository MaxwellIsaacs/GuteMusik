// Test helpers: `import { withPluginAPI, createMockPluginAPI } from '@gutemusik/sdk/testing'`.
//
//   const html = renderToStaticMarkup(withPluginAPI(<MyView />, { audio: { state: { currentTrack } } }));

import React from 'react';
import { PluginAPIProvider } from '../context/PluginContext';
import { createMockPluginAPI, type MockPluginAPIOverrides } from './mock';

export { createMockPluginAPI, createMemoryStorage, type MockPluginAPIOverrides } from './mock';
/** For handing a view a full PluginHostAPI of your own. */
export { PluginAPIProvider };

/** Wrap `element` so usePluginAPI() inside it returns createMockPluginAPI(overrides). */
export function withPluginAPI(element: React.ReactElement, overrides: MockPluginAPIOverrides = {}): React.ReactElement {
  return React.createElement(PluginAPIProvider, { value: createMockPluginAPI(overrides) }, element);
}
