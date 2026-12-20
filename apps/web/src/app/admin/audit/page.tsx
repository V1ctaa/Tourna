import Link from 'next/link';
import type { Metadata } from 'next';
import { AdminDenied, Field, Unavailable } from '@/components/ui';
import { api, ApiFail } from '@/lib/api';
import { requireUser } from '@/lib/session';
export const metadata: Metadata = { title: 'Audit log · Administrator' };

interface Ev { seq: number; at: string; actorId: string | null; action: string; entityType: string; entityId: string | null }

export default async function AdminAudit({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const user = await requireUser('/admin/audit');
  if (!user.ok) return <Unavailable />;
  const action = q.action && /^[a-z_.]{1,50}$/.test(q.action) ? q.action : '';
  const before = q.before && /^\d{1,15}$/.test(q.before) ? q.before : '';
  const params = new URLSearchParams({ limit: '50' }); if (action) params.set('action', action); if (before) params.set('before', before);
  let data: { items: Ev[]; nextBefore: number | null };
  try { data = await api(`/api/v1/admin/audit?${params}`, { token: user.token }); }
  catch (e) { if (e instanceof ApiFail && e.status === 403) return <AdminDenied code={e.code} />; if (e instanceof ApiFail && e.status >= 500) return <Unavailable />; throw e; }
  return (
    <>
      <h1>Audit log</h1>
      <form method="get" action="/admin/audit" role="search">
        <Field id="action" label="Only this action (for example user.register)" required={false} maxLength={50} defaultValue={action} />
        <button className="primary" type="submit">Filter</button>
      </form>
      <div style={{ overflowX: 'auto' }}>
        <table>
          <caption className="sr-only">Recent security and administrative events, newest first</caption>
          <thead><tr><th scope="col">#</th><th scope="col">When</th><th scope="col">Action</th><th scope="col">By</th><th scope="col">About</th></tr></thead>
          <tbody>{data.items.map((e) => (<tr key={e.seq}><td>{e.seq}</td><td>{new Date(e.at).toISOString().replace('T', ' ').slice(0, 19)}</td><td className="mono">{e.action}</td><td className="mono">{e.actorId ? e.actorId.slice(0, 8) : 'system'}</td><td className="mono">{e.entityType}{e.entityId ? ` ${e.entityId.slice(0, 8)}` : ''}</td></tr>))}</tbody>
        </table>
      </div>
      {data.nextBefore ? <p><Link rel="next" href={`/admin/audit?${new URLSearchParams({ ...(action ? { action } : {}), before: String(data.nextBefore) })}`}>Older events</Link></p> : null}
      <p><Link href="/admin">Back to administrator tools</Link></p>
    </>
  );
}
