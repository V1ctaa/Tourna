import type { NextRequest } from 'next/server';
import { api, ApiFail } from '@/lib/api';
import { SESSION_COOKIE } from '@/lib/config';
import { checkOrigin, clientIp, formFields, redirectTo } from '@/lib/http';

export async function POST(req: NextRequest) {
  const bad = checkOrigin(req); if (bad) return bad;
  const f = await formFields(req);
  const signedIn = !!req.cookies.get(SESSION_COOKIE)?.value;
  try {
    await api('/api/v1/auth/verify-email', { method: 'POST', body: { token: f.token ?? '' }, ip: clientIp(req) });
    return redirectTo(req, signedIn ? '/dashboard?m=verified' : '/login?m=verified');
  } catch (e) {
    return redirectTo(req, `/verify-email?e=${encodeURIComponent(e instanceof ApiFail ? e.code : 'unknown')}`);
  }
}
