import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { COOKIE_SECURE, PUBLIC_URL } from './config';

/** The origin users reach this site on. Prefer the configured URL; otherwise trust the proxy headers, then the request URL. */
export function publicOrigin(req: NextRequest): string {
  if (PUBLIC_URL) return new URL(PUBLIC_URL).origin;
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  const proto = req.headers.get('x-forwarded-proto') ?? (COOKIE_SECURE ? 'https' : 'http');
  return host ? `${proto}://${host}` : new URL(req.url).origin;
}

/**
 * CSRF defence for state-changing requests (together with SameSite=Lax cookies): the browser always sends Origin on cross-site POSTs.
 * A missing or foreign Origin is refused. Returns a 403 response, or null when the request is fine.
 */
export function checkOrigin(req: NextRequest): NextResponse | null {
  const origin = req.headers.get('origin');
  if (!origin || origin === 'null') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  let host: string;
  try { host = new URL(origin).host; } catch { return NextResponse.json({ error: 'forbidden' }, { status: 403 }); }
  const mine = new URL(publicOrigin(req)).host;
  const direct = req.headers.get('host');
  if (host !== mine && host !== direct) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  return null;
}

/** Only same-site relative paths are allowed as post-login destinations (no open redirects). */
export function safeNext(v: unknown, fallback = '/dashboard'): string {
  if (typeof v !== 'string' || v.length > 200) return fallback;
  if (!v.startsWith('/') || v.startsWith('//') || v.includes('\\') || /[\r\n\t]/.test(v)) return fallback;
  return v;
}

export function redirectTo(req: NextRequest, path: string): NextResponse {
  const res = NextResponse.redirect(new URL(path, publicOrigin(req)), 303);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

export const clientIp = (req: NextRequest): string | null => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null;

export async function formFields(req: NextRequest): Promise<Record<string, string>> {
  const f = await req.formData();
  const out: Record<string, string> = {};
  for (const [k, v] of f.entries()) if (typeof v === 'string') out[k] = v;
  return out;
}

export function setCookie(res: NextResponse, name: string, value: string, opts: { expires?: Date; maxAge?: number; path?: string } = {}) {
  res.cookies.set(name, value, { httpOnly: true, secure: COOKIE_SECURE, sameSite: 'lax', path: opts.path ?? '/', ...(opts.expires ? { expires: opts.expires } : {}), ...(opts.maxAge !== undefined ? { maxAge: opts.maxAge } : {}) });
}
export function clearCookie(res: NextResponse, name: string, path = '/') {
  res.cookies.set(name, '', { httpOnly: true, secure: COOKIE_SECURE, sameSite: 'lax', path, maxAge: 0 });
}
