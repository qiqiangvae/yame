import { api } from '../api';

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
};

/** Blob URLs are shared between the workspace and the settings preview. */
const cache = new Map<string, Promise<string>>();

function mimeOf(rel: string): string {
  const ext = rel.split('.').pop()?.toLowerCase() ?? '';
  return MIME[ext] ?? 'application/octet-stream';
}

/** Read an app-managed background image once and return a reusable Blob URL. */
export function loadBackgroundUrl(rel: string): Promise<string> {
  const hit = cache.get(rel);
  if (hit) return hit;

  const pending = api
    .readBackground(rel)
    .then((bytes) => URL.createObjectURL(new Blob([bytes], { type: mimeOf(rel) })))
    .catch((error) => {
      cache.delete(rel);
      throw error;
    });
  cache.set(rel, pending);
  return pending;
}

/** Drop a cached image (and its Blob URL) after replacing or removing it. */
export function releaseBackgroundUrl(rel: string): void {
  const hit = cache.get(rel);
  if (!hit) return;
  cache.delete(rel);
  hit.then((url) => URL.revokeObjectURL(url)).catch(() => undefined);
}