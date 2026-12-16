import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { MFA_SETUP_COOKIE } from '@/lib/config';
import { redirectTo, setCookie } from '@/lib/http';
export const POST = (req: NextRequest) => authedForm(req, '/settings/security', async ({ token, ip }) => {
  const r = await api<{ secret: string; otpauthUrl: string }>('/api/v1/auth/mfa/setup', { method: 'POST', token, ip });
  const res = redirectTo(req, '/settings/security');
  setCookie(res, MFA_SETUP_COOKIE, JSON.stringify({ secret: r.secret, url: r.otpauthUrl }), { maxAge: 600, path: '/settings/security' });
  return res;
});
