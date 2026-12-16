import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { redirectTo } from '@/lib/http';
export const POST = (req: NextRequest) => authedForm(req, '/settings/security', async ({ token, f, ip }) => {
  const body: Record<string, string> = { password: f.password ?? '' };
  if (f.recoveryCode?.trim()) body.recoveryCode = f.recoveryCode.trim(); else body.code = (f.code ?? '').trim();
  await api('/api/v1/auth/mfa/disable', { method: 'POST', token, body, ip });
  return redirectTo(req, '/settings/security?m=mfa_disabled');
});
