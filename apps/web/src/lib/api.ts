import { API_URL } from './config';

export class ApiFail extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

/** Server-side call to the Global Arena API. The session token is passed in explicitly and never sent to the browser. */
export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; token?: string | null; ip?: string | null } = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.ip) headers['x-forwarded-for'] = opts.ip;   // the API rate-limits by client address, so the real address must reach it
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { method: opts.method ?? 'GET', headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined, cache: 'no-store' });
  } catch {
    throw new ApiFail(503, 'api_unreachable', 'The service is temporarily unavailable.');
  }
  const text = await res.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  if (!res.ok) throw new ApiFail(res.status, json?.error?.code ?? 'unknown', json?.error?.message ?? 'Request failed.');
  return json as T;
}
