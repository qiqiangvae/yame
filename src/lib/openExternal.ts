/** Opens an http(s) URL in the system browser; false when nothing opened it. */
export async function openExternal(url: string): Promise<boolean> {
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
    return true;
  } catch {
    // Browser preview and blocked openers still get a working link.
    return window.open(url, '_blank', 'noreferrer') !== null;
  }
}
