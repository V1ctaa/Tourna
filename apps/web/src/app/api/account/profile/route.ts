import type { NextRequest } from 'next/server';
import { api } from '@/lib/api';
import { authedForm } from '@/lib/actions';
import { redirectTo } from '@/lib/http';
export const POST = (req: NextRequest) => authedForm(req, '/settings/profile', async ({ token, f, ip }) => {
  const body: Record<string, string> = {
    displayName: f.displayName ?? '', username: f.username ?? '', bio: f.bio ?? '', city: f.city ?? '',
    visibility: f.visibility ?? '',
  };
  if (f.countryCode?.trim()) body.countryCode = f.countryCode.trim();   // the API cannot clear a country yet, so an empty box means "unchanged"
  await api('/api/v1/users/me', { method: 'PATCH', token, body, ip });
  return redirectTo(req, '/settings/profile?m=profile_saved');
});
