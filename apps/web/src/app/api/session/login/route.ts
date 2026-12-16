import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { api, ApiFail } from '@/lib/api';
import { MFA_COOKIE, SESSION_COOKIE } from '@/lib/config';
import { checkOrigin, clientIp, formFields, redirectTo, safeNext, setCookie } from '@/lib/http';

export async function POST(req: NextRequest): Promise<NextResponse> {
  const bad = checkOrigin(req); if (bad) return bad;
  const f = await formFields(req);
  const next = safeNext(f.next, '');
  try {
    const r = await api<{ token?: string; expiresAt: string; mfaRequired?: boolean; mfaToken?: string }>('/api/v1/auth/login',
      { method: 'POST', body: { email: f.email ?? '', password: f.password ?? '' }, ip: clientIp(req) });
    if (r.mfaRequired && r.mfaToken) {
      const res = redirectTo(req, `/login/mfa${next ? `?next=${encodeURIComponent(next)}` : ''}`);
      setCookie(res, MFA_COOKIE, r.mfaToken, { maxAge: 300 });
      return res;
    }
    const res = redirectTo(req, next || '/dashboard');
    setCookie(res, SESSION_COOKIE, r.token!, { expires: new Date(r.expiresAt) });
    return res;
  } catch (e) {
    const code = e instanceof ApiFail ? e.code : 'unknown';
    return redirectTo(req, `/login?e=${encodeURIComponent(code)}${next ? `&next=${encodeURIComponent(next)}` : ''}`);
  }
}
