import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { ApiFail } from './api';
import { SESSION_COOKIE } from './config';
import { checkOrigin, clientIp, formFields, redirectTo } from './http';

/** Common shell for form-posting routes: CSRF check, session required, errors mapped to a redirect with a fixed error code. */
export async function authedForm(
  req: NextRequest, failPath: string,
  run: (a: { token: string; f: Record<string, string>; ip: string | null }) => Promise<NextResponse>,
): Promise<NextResponse> {
  const bad = checkOrigin(req); if (bad) return bad;
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return redirectTo(req, '/login');
  const f = await formFields(req);
  try { return await run({ token, f, ip: clientIp(req) }); } catch (e) { return fail(req, failPath, e); }
}

export function fail(req: NextRequest, path: string, e: unknown): NextResponse {
  if (e instanceof ApiFail) {
    if (e.status === 401 && e.code === 'unauthenticated') return redirectTo(req, '/api/session/expired');
    return redirectTo(req, `${path}${path.includes('?') ? '&' : '?'}e=${encodeURIComponent(e.code)}`);
  }
  console.error('web action failed', e);
  return redirectTo(req, `${path}${path.includes('?') ? '&' : '?'}e=unknown`);
}
