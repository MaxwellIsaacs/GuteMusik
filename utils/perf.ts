// Dev-only timing log. `perfMark('label', t0)` prints the elapsed time since
// `t0` (a performance.now() stamp) with ms since page start, so cold start,
// library load, search and click-to-sound can be read off the console.

import { invoke } from '@tauri-apps/api/core';

const enabled = typeof import.meta !== 'undefined' && !!import.meta.env?.DEV;

export function perfMark(label: string, t0?: number, detail?: string): void {
  if (!enabled) return;
  const now = performance.now();
  const dur = t0 === undefined ? '' : ` ${(now - t0).toFixed(1)}ms`;
  const line = `[perf +${now.toFixed(0)}ms] ${label}${dur}${detail ? ` (${detail})` : ''}`;
  console.info(line);
  // Mirror into the Rust log so webview and backend timings read as one timeline.
  invoke('perf_log', { message: line }).catch(() => {});
}
