import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { redirectTo } from '@/lib/http';
export const POST = (req: NextRequest) => authedForm(req, '/dashboard', async ({ token, ip }) => {
  await api('/api/v1/users/me/guardian-consent/resend', { method: 'POST', token, ip });
  return redirectTo(req, '/dashboard?m=guardian_resent');
});
