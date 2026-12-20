import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { checkOrigin, clientIp, formFields, redirectTo } from '@/lib/http';
export async function POST(req: NextRequest) {
  const bad = checkOrigin(req); if (bad) return bad;
  const f = await formFields(req);
  const decision = f.decision === 'approve' ? 'approve' : f.decision === 'decline' ? 'decline' : null;
  if (!decision) return redirectTo(req, '/guardian-consent?e=invalid_guardian');
  try {
    await api('/api/v1/guardian-consent/decision', { method: 'POST', body: { token: f.token ?? '', decision }, ip: clientIp(req) });
    return redirectTo(req, `/guardian-consent?m=${decision === 'approve' ? 'guardian_approved' : 'guardian_declined'}`);
  } catch { return redirectTo(req, '/guardian-consent?e=invalid_guardian'); }
}
