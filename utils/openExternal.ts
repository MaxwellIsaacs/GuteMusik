import { open } from '@tauri-apps/plugin-shell';

/** Opens an https URL in the user's browser (Tauri shell), falling back to window.open outside Tauri. */
export async function openExternal(url: string): Promise<void> {
  if (!/^https:\/\//.test(url)) return;
  try {
    await open(url);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
