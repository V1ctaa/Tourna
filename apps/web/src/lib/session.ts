import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { api, ApiFail } from './api';
import { SESSION_COOKIE } from './config';
import type { Me } from './types';

export async function sessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export type UserResult = { ok: true; me: Me; token: string } | { ok: false };

/**
 * Loads the signed-in user, redirects to sign-in when there is no valid session, and reports { ok: false } when the API is unreachable
 * so the page can render a server-side "temporarily unavailable" message. A dead session is cleared by /api/session/expired
 * (pages cannot edit cookies).
 */
export async function requireUser(returnTo: string): Promise<UserResult> {
  const token = await sessionToken();
  if (!token) redirect(`/login?next=${encodeURIComponent(returnTo)}`);
  try {
    return { ok: true, me: await api<Me>('/api/v1/users/me', { token }), token };
  } catch (e) {
    if (e instanceof ApiFail && e.status === 401) redirect(`/api/session/expired?next=${encodeURIComponent(returnTo)}`);
    if (e instanceof ApiFail && (e.status === 503 || e.status >= 500)) return { ok: false };
    throw e;
  }
}
