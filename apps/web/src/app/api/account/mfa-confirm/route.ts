import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { FLASH_CODES_COOKIE, MFA_SETUP_COOKIE } from '@/lib/config';
import { clearCookie, redirectTo, setCookie } from '@/lib/http';
export const POST = (req: NextRequest) => authedForm(req, '/settings/security', async ({ token, f, ip }) => {
  const r = await api<{ recoveryCodes: string[] }>('/api/v1/auth/mfa/confirm', { method: 'POST', token, body: { code: (f.code ?? '').trim() }, ip });
  const res = redirectTo(req, '/settings/security?m=mfa_enabled');
  setCookie(res, FLASH_CODES_COOKIE, JSON.stringify({ n: randomUUID(), codes: r.recoveryCodes }), { maxAge: 60, path: '/settings/security' });
  clearCookie(res, MFA_SETUP_COOKIE, '/settings/security');
  return res;
});
