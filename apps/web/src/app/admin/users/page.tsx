import Link from 'next/link';
import type { Metadata } from 'next';
import { AdminDenied, Field, Flash, Unavailable } from '@/components/ui';
import { api, ApiFail } from '@/lib/api';
import { isUuid } from '@/lib/ids';
import { requireUser } from '@/lib/session';
export const metadata: Metadata = { title: 'Users · Administrator' };

interface Row { id: string; username: string; displayName: string; email: string; status: string; suspendedReason: string | null; emailVerified: boolean; mfaEnabled: boolean; guardianConsent: string; roles: string[] }

export default async function AdminUsers({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const user = await requireUser('/admin/users');
  if (!user.ok) return <Unavailable />;
  const text = (q.q ?? '').slice(0, 100); const status = ['active', 'suspended', 'deleted'].includes(q.status ?? '') ? q.status! : '';
  const cursor = q.cursor && isUuid(q.cursor) ? q.cursor : '';
  const params = new URLSearchParams({ limit: '20' }); if (text) params.set('q', text); if (status) params.set('status', status); if (cursor) params.set('cursor', cursor);
  let data: { items: Row[]; nextCursor: string | null };
  try { data = await api(`/api/v1/admin/users?${params}`, { token: user.token }); }
  catch (e) { if (e instanceof ApiFail && e.status === 403) return <AdminDenied code={e.code} />; if (e instanceof ApiFail && e.status >= 500) return <Unavailable />; throw e; }
  const keep = new URLSearchParams(); if (text) keep.set('q', text); if (status) keep.set('status', status);
  const back = `/admin/users${keep.toString() ? `?${keep}` : ''}`;
  return (
    <>
      <h1>Users</h1>
      <Flash e={q.e} m={q.m} />
      <form method="get" action="/admin/users" role="search">
        <Field id="q" label="Search (username, name or email starts with)" required={false} maxLength={100} defaultValue={text} />
        <div className="field"><label htmlFor="status">Status</label>
          <select id="status" name="status" defaultValue={status}><option value="">Any</option><option value="active">Active</option><option value="suspended">Suspended</option><option value="deleted">Deleted</option></select></div>
        <button className="primary" type="submit">Search</button>
      </form>
      <ul className="plain">
        {data.items.map((u) => (
          <li className="card" key={u.id}>
            <strong>{u.displayName}</strong> <span className="mono">@{u.username}</span> <span className="pill">{u.status}</span>
            <div className="hint">{u.email} · email {u.emailVerified ? 'verified' : 'not verified'} · two-factor {u.mfaEnabled ? 'on' : 'off'} · guardian consent: {u.guardianConsent.replace('_', ' ')}{u.roles.length ? ` · ${u.roles.join(', ')}` : ''}</div>
            {u.status === 'suspended' && u.suspendedReason ? <div className="hint">Reason: {u.suspendedReason}</div> : null}
            {u.status === 'active' ? (
              <form method="post" action="/api/account/admin-suspend">
                <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="back" value={back} />
                <label htmlFor={`reason-${u.id}`}>Reason for suspending {u.displayName}: </label>
                <input id={`reason-${u.id}`} name="reason" required minLength={3} maxLength={200} />{' '}
                <button className="danger" type="submit">Suspend</button>
              </form>
            ) : u.status === 'suspended' ? (
              <form method="post" action="/api/account/admin-reactivate">
                <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="back" value={back} />
                <button className="primary" type="submit" aria-label={`Reactivate ${u.displayName}`}>Reactivate</button>
              </form>
            ) : null}
          </li>))}
      </ul>
      {data.items.length === 0 ? <p>No accounts match.</p> : null}
      {data.nextCursor ? <p><Link rel="next" href={`/admin/users?${new URLSearchParams({ ...(text ? { q: text } : {}), ...(status ? { status } : {}), cursor: data.nextCursor })}`}>Next page</Link></p> : null}
      <p><Link href="/admin">Back to administrator tools</Link></p>
    </>
  );
}
