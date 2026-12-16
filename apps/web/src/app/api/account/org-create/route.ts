import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { redirectTo } from '@/lib/http';
export const POST = (req: NextRequest) => authedForm(req, '/organisations', async ({ token, f, ip }) => {
  const body: Record<string, string> = { name: f.name ?? '', kind: f.kind ?? '' };
  if (f.countryCode?.trim()) body.countryCode = f.countryCode.trim();
  const org = await api<{ id: string }>('/api/v1/organisations', { method: 'POST', token, body, ip });
  return redirectTo(req, `/organisations/${org.id}`);
});
