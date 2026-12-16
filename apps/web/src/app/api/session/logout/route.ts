import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { MFA_COOKIE, SESSION_COOKIE } from '@/lib/config';
import { checkOrigin, clearCookie, clientIp, redirectTo } from '@/lib/http';

export async function POST(req: NextRequest): Promise<NextResponse> {
  const bad = checkOrigin(req); if (bad) return bad;
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (token) { try { await api('/api/v1/auth/logout', { method: 'POST', token, ip: clientIp(req) }); } catch { /* the session is dropped locally either way */ } }
  const res = redirectTo(req, '/login?m=signed_out');
  clearCookie(res, SESSION_COOKIE); clearCookie(res, MFA_COOKIE);
  return res;
}
