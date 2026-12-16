import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { redirectTo } from '@/lib/http';
import { isUuid } from '@/lib/ids';
const ALLOWED = ['official', 'tournament_supervisor', 'organiser'];   // organisation roles only; platform roles are never granted from this screen
export const POST = async (req: NextRequest) => authedForm(req, '/organisations', async ({ token, f, ip }) => {
  if (!isUuid(f.orgId) || !isUuid(f.userId) || !ALLOWED.includes(f.role)) return redirectTo(req, '/organisations?e=not_found');
  const back = `/organisations/${f.orgId}/members`;
  try {
    await api(`/api/v1/users/${f.userId}/roles`, { method: 'POST', token, body: { role: f.role, scopeId: f.orgId }, ip });
    return redirectTo(req, `${back}?m=role_granted`);
  } catch (e) { const code = (e as { code?: string }).code ?? 'unknown'; return redirectTo(req, `${back}?e=${encodeURIComponent(code)}`); }
});
