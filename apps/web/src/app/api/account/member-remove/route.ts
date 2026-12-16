import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { redirectTo } from '@/lib/http';
import { isUuid } from '@/lib/ids';
export const POST = async (req: NextRequest) => authedForm(req, '/organisations', async ({ token, f, ip }) => {
  if (!isUuid(f.orgId) || !isUuid(f.userId)) return redirectTo(req, '/organisations?e=not_found');
  const back = `/organisations/${f.orgId}/members`;
  try {
    await api(`/api/v1/organisations/${f.orgId}/members/${f.userId}`, { method: 'DELETE', token, ip });
    return redirectTo(req, `${back}?m=member_removed`);
  } catch (e) { const code = (e as { code?: string }).code ?? 'unknown'; return redirectTo(req, `${back}?e=${encodeURIComponent(code)}`); }
});
