import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { redirectTo } from '@/lib/http';
import { isUuid } from '@/lib/ids';
export const POST = async (req: NextRequest) => authedForm(req, '/organisations', async ({ token, f, ip }) => {
  if (!isUuid(f.orgId) || !isUuid(f.userId) || !isUuid(f.assignmentId)) return redirectTo(req, '/organisations?e=not_found');
  const back = `/organisations/${f.orgId}/members`;
  try {
    await api(`/api/v1/users/${f.userId}/roles/${f.assignmentId}`, { method: 'DELETE', token, ip });
    return redirectTo(req, `${back}?m=role_revoked`);
  } catch (e) { const code = (e as { code?: string }).code ?? 'unknown'; return redirectTo(req, `${back}?e=${encodeURIComponent(code)}`); }
});
