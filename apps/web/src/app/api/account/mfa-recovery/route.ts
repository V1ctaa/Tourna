import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { FLASH_CODES_COOKIE } from '@/lib/config';
import { redirectTo, setCookie } from '@/lib/http';
export const POST = (req: NextRequest) => authedForm(req, '/settings/security', async ({ token, f, ip }) => {
  const r = await api<{ recoveryCodes: string[] }>('/api/v1/auth/mfa/recovery-codes', { method: 'POST', token, body: { code: (f.code ?? '').trim() }, ip });
  const res = redirectTo(req, '/settings/security');
  setCookie(res, FLASH_CODES_COOKIE, JSON.stringify({ n: randomUUID(), codes: r.recoveryCodes }), { maxAge: 60, path: '/settings/security' });
  return res;
});
