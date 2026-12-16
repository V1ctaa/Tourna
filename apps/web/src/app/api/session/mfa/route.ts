import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { api, ApiFail } from '@/lib/api';
import { MFA_COOKIE, SESSION_COOKIE } from '@/lib/config';
import { checkOrigin, clientIp, clearCookie, formFields, redirectTo, safeNext, setCookie } from '@/lib/http';

export async function POST(req: NextRequest): Promise<NextResponse> {
  const bad = checkOrigin(req); if (bad) return bad;
  const mfaToken = req.cookies.get(MFA_COOKIE)?.value;
  if (!mfaToken) return redirectTo(req, '/login');
  const f = await formFields(req);
  const next = safeNext(f.next, '/dashboard');
  const body: Record<string, string> = { mfaToken };
  if (f.recoveryCode?.trim()) body.recoveryCode = f.recoveryCode.trim(); else body.code = (f.code ?? '').trim();
  try {
    const r = await api<{ token: string; expiresAt: string }>('/api/v1/auth/mfa/verify', { method: 'POST', body, ip: clientIp(req) });
    const res = redirectTo(req, next);
    setCookie(res, SESSION_COOKIE, r.token, { expires: new Date(r.expiresAt) });
    clearCookie(res, MFA_COOKIE);
    return res;
  } catch (e) {
    const code = e instanceof ApiFail ? e.code : 'unknown';
    const res = redirectTo(req, code === 'invalid_challenge' ? `/login?e=${code}` : `/login/mfa?e=${encodeURIComponent(code)}`);
    if (code === 'invalid_challenge') clearCookie(res, MFA_COOKIE);
    return res;
  }
}
