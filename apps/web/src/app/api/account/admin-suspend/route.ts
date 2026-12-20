import type { NextRequest } from 'next/server';
import { api, ApiFail } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { redirectTo } from '@/lib/http';
import { adminBack } from '@/lib/admin';
import { isUuid } from '@/lib/ids';
export const POST = (req: NextRequest) => authedForm(req, '/admin/users', async ({ token, f, ip }) => {
  const back = adminBack(f.back, '/admin/users');
  if (!isUuid(f.userId)) return redirectTo(req, `${back}${back.includes('?') ? '&' : '?'}e=not_found`);
  try { await api(`/api/v1/admin/users/${f.userId}/suspend`, { method: 'POST', token, body: { reason: f.reason ?? '' }, ip }); return redirectTo(req, `${back}${back.includes('?') ? '&' : '?'}m=user_suspended`); }
  catch (e) { if (e instanceof ApiFail && e.status === 401) throw e; return redirectTo(req, `${back}${back.includes('?') ? '&' : '?'}e=${encodeURIComponent(e instanceof ApiFail ? e.code : 'unknown')}`); }
});
