import React from 'react';
import { PluginDefinition } from '../types';
import { PluginProvider } from '../context/PluginContext';

/** A failing plugin part (service, settings panel) must not take the app down; it just stops. */
export class PluginSilentBoundary extends React.Component<{ id: string; part?: string; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { console.error(`[plugin ${this.props.id}] ${this.props.part ?? 'service'} crashed:`, error); }
  render() { return this.state.failed ? null : this.props.children; }
}

/**
 * Mounts the `service` of every enabled plugin. Each gets usePluginAPI()
 * without the 4 Hz progress ticks (live={false}); services that use the app
 * contexts directly are unaffected, since the provider does not re-create them.
 */
export const PluginServices: React.FC<{ plugins: PluginDefinition[] }> = React.memo(({ plugins }) => (
  <>
    {plugins.map(p => {
      const Service = p.service;
      return Service ? (
        <PluginSilentBoundary key={p.id} id={p.id}>
          <PluginProvider pluginId={p.id} permissions={p.permissions} live={false}>
            <Service />
          </PluginProvider>
        </PluginSilentBoundary>
      ) : null;
    })}
  </>
));
