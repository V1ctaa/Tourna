import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { api, ApiFail } from '@/lib/api';
import { SESSION_COOKIE } from '@/lib/config';
import { checkOrigin, clientIp, formFields, redirectTo, setCookie } from '@/lib/http';

export async function POST(req: NextRequest): Promise<NextResponse> {
  const bad = checkOrigin(req); if (bad) return bad;
  const f = await formFields(req);
  const body: Record<string, string> = { email: f.email ?? '', password: f.password ?? '', username: f.username ?? '', displayName: f.displayName ?? '' };
  if (f.dateOfBirth) body.dateOfBirth = f.dateOfBirth;
  if (f.guardianEmail?.trim()) body.guardianEmail = f.guardianEmail.trim();
  try {
    const r = await api<{ token: string; expiresAt: string }>('/api/v1/auth/register', { method: 'POST', body, ip: clientIp(req) });
    const res = redirectTo(req, '/dashboard?m=registered');
    setCookie(res, SESSION_COOKIE, r.token, { expires: new Date(r.expiresAt) });
    return res;
  } catch (e) {
    return redirectTo(req, `/register?e=${encodeURIComponent(e instanceof ApiFail ? e.code : 'unknown')}`);
  }
}
