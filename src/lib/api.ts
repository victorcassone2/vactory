const token = document.querySelector<HTMLMetaElement>('meta[name="factory-token"]')?.content ?? '';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The error's JSON body, for refusals the page acts on (e.g. { code: 'uncommitted', files }). */
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

let onStale: (() => void) | null = null;
export function onStaleToken(fn: () => void) {
  onStale = fn;
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? 'GET',
    headers: { 'x-factory-token': token, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => undefined);
  if (res.status === 401) onStale?.();
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | undefined)?.error ?? `Request failed (${res.status})`, data as Record<string, unknown> | undefined);
  // Every Vactory endpoint answers with JSON. Anything else is not an empty result: it usually means
  // this page is newer than the running server.
  if (data === undefined) throw new ApiError(res.status, 'Vactory’s server sent an unexpected answer. If Vactory was updated, restart it.');
  return data as T;
}

export function wsUrl() {
  return `ws://${location.host}/ws?token=${encodeURIComponent(token)}`;
}
