/**
 * Images uploaded to Linear. Reading them needs the API key, which only the server has, so the page
 * asks Vactory for each one and shows it as a data: URL. Each is fetched once per page load.
 */
import { api } from './api';

const cache = new Map<string, Promise<{ mediaType: string; data: string }>>();

export function linearImage(url: string): Promise<{ mediaType: string; data: string }> {
  let p = cache.get(url);
  if (!p) {
    p = api<{ mediaType: string; data: string }>(`/tickets/image?url=${encodeURIComponent(url)}`);
    cache.set(url, p);
    p.catch(() => cache.delete(url)); // try again next time
  }
  return p;
}

/** The image as a file, so it can be attached like one the person chose. */
export async function linearImageFile(url: string, name: string): Promise<File> {
  const { mediaType, data } = await linearImage(url);
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const ext = mediaType.split('/')[1].replace('jpeg', 'jpg');
  return new File([bytes], /\.\w{3,4}$/.test(name) ? name : `${name}.${ext}`, { type: mediaType });
}
