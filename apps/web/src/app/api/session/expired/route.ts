import type { NextRequest } from 'next/server';
import { MFA_COOKIE, SESSION_COOKIE } from '@/lib/config';
import { clearCookie, redirectTo, safeNext } from '@/lib/http';

// Reached when the API says the session is dead. Clears the cookies, then sends the person to sign in.
export async function GET(req: NextRequest) {
  const next = safeNext(req.nextUrl.searchParams.get('next'), '');
  const res = redirectTo(req, `/login?e=session_expired${next ? `&next=${encodeURIComponent(next)}` : ''}`);
  clearCookie(res, SESSION_COOKIE); clearCookie(res, MFA_COOKIE);
  return res;
}
