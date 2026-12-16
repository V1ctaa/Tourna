import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { api, ApiFail } from '@/lib/api';
import { Unavailable } from '@/components/ui';
import { sessionToken } from '@/lib/session';
import type { Me } from '@/lib/types';
import type { OrgSummary } from '@/lib/types';

export const metadata: Metadata = { title: 'Organisation' };

export default async function OrganisationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  let org: OrgSummary;
  try { org = await api<OrgSummary>(`/api/v1/organisations/${id}`); }
  catch (e) {
    if (e instanceof ApiFail && (e.status === 404 || e.status === 400)) notFound();
    if (e instanceof ApiFail && e.status >= 500) return <Unavailable />;
    throw e;
  }
  // The management link is shown only to organisers of this organisation and platform administrators. The API enforces the same rule.
  let canManage = false;
  const token = await sessionToken();
  if (token) {
    try {
      const me = await api<Me>('/api/v1/users/me', { token });
      canManage = me.roles.some((r) => (r.role === 'organiser' && r.scopeId === id) || (r.role === 'platform_admin' && !r.scopeId));
    } catch { /* not signed in properly: show the public page */ }
  }
  return (
    <>
      <h1>{org.name}</h1>
      <dl>
        <dt>Type</dt><dd>{org.kind.replace(/_/g, ' ')}</dd>
        <dt>Country</dt><dd>{org.countryCode ?? 'not set'}</dd>
        <dt>Status</dt><dd>{org.verified ? <span className="pill">verified</span> : <span className="pill">not yet verified</span>}</dd>
        <dt>Members</dt><dd>{org.memberCount ?? 0}</dd>
      </dl>
      {canManage ? <p><Link className="button" href={`/organisations/${id}/members`}>Manage members</Link></p> : null}
      <p><Link href="/organisations">Back to organisations</Link></p>
    </>
  );
}
