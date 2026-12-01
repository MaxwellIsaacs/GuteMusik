// Is the main window off-screen? WebKitGTK on Wayland never reports it:
// `document.visibilityState` stays "visible" and no `visibilitychange` fires
// when sway moves the window to another workspace (measured on 2.54; the
// compositor kept rendering 60 fps). The only signal that does fire is focus:
// sway unfocuses a window it hides, and GTK forwards that as a DOM `blur` and
// a Tauri `tauri://blur`. So "hidden" here means "unfocused", which also
// covers the visible-but-unfocused case (pausing decorative animations
// there is the intended trade).
//
// Effects: `<html data-hidden>` (CSS pauses every animation under it) and the
// `onWindowHidden` subscribers (the progress store stops notifying React).

import { listen } from '@tauri-apps/api/event';

let hidden = false;
const subs = new Set<(hidden: boolean) => void>();

function set(next: boolean): void {
  if (next === hidden) return;
  hidden = next;
  document.documentElement.toggleAttribute('data-hidden', next);
  subs.forEach(s => s(next));
}

export function isWindowHidden(): boolean {
  return hidden;
}

export function onWindowHidden(cb: (hidden: boolean) => void): () => void {
  subs.add(cb);
  return () => { subs.delete(cb); };
}

/** Call once at startup. Idempotent. */
let installed = false;
export function installWindowHiddenTracking(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const update = () => set(document.hidden || !document.hasFocus());
  window.addEventListener('blur', update);
  window.addEventListener('focus', update);
  document.addEventListener('visibilitychange', update);
  // Tauri's window focus events (tao) in case the DOM ones are missed.
  listen('tauri://blur', () => set(true)).catch(() => {});
  listen('tauri://focus', () => set(false)).catch(() => {});
}
