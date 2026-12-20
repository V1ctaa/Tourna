import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { MFA_COOKIE, SESSION_COOKIE } from '@/lib/config';
import { clearCookie, redirectTo } from '@/lib/http';
export const POST = (req: NextRequest) => authedForm(req, '/settings/privacy', async ({ token, f, ip }) => {
  const body: Record<string, string> = { password: f.password ?? '' };
  if (f.recoveryCode?.trim()) body.recoveryCode = f.recoveryCode.trim(); else if (f.code?.trim()) body.code = f.code.trim();
  await api('/api/v1/users/me', { method: 'DELETE', token, body, ip });
  const res = redirectTo(req, '/login?m=account_deleted');
  clearCookie(res, SESSION_COOKIE); clearCookie(res, MFA_COOKIE);
  return res;
});
