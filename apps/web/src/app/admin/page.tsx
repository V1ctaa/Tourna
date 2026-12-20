import Link from 'next/link';
import type { Metadata } from 'next';
import { AdminDenied, Unavailable } from '@/components/ui';
import { api, ApiFail } from '@/lib/api';
import { requireUser } from '@/lib/session';
export const metadata: Metadata = { title: 'Administrator tools' };

export default async function Admin() {
  const user = await requireUser('/admin');
  if (!user.ok) return <Unavailable />;
  try { await api('/api/v1/admin/users?limit=1', { token: user.token }); }
  catch (e) { if (e instanceof ApiFail && e.status === 403) return <AdminDenied code={e.code} />; if (e instanceof ApiFail && e.status >= 500) return <Unavailable />; throw e; }
  return (
    <>
      <h1>Administrator tools</h1>
      <ul className="plain">
        <li className="card"><Link href="/admin/users">Users</Link><p className="hint">Search accounts, suspend or reactivate them.</p></li>
        <li className="card"><Link href="/admin/organisations">Organisations</Link><p className="hint">Review and verify organisations.</p></li>
        <li className="card"><Link href="/admin/audit">Audit log</Link><p className="hint">What happened, and who did it.</p></li>
      </ul>
    </>
  );
}
