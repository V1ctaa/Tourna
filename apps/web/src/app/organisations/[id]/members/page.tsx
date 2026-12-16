import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Field, Flash, Unavailable } from '@/components/ui';
import { api, ApiFail } from '@/lib/api';
import { isUuid } from '@/lib/ids';
import { requireUser } from '@/lib/session';
export const metadata: Metadata = { title: 'Organisation members' };

interface Member { userId: string; username: string; displayName: string; joinedAt: string; roles: { id: string; role: string }[] }
const ORG_ROLES: [string, string][] = [['official', 'Official (scorer, referee)'], ['tournament_supervisor', 'Tournament supervisor'], ['organiser', 'Organiser']];

export default async function Members({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params; const q = await searchParams;
  if (!isUuid(id)) notFound();
  const user = await requireUser(`/organisations/${id}/members`);
  if (!user.ok) return <Unavailable />;
  const limit = q.limit && /^\d{1,3}$/.test(q.limit) ? q.limit : '20';
  const cursor = q.cursor && isUuid(q.cursor) ? q.cursor : null;
  let org: { name: string }; let page: { items: Member[]; nextCursor: string | null } | null = null; let forbidden = false;
  try {
    org = await api<{ name: string }>(`/api/v1/organisations/${id}`);
    try { page = await api(`/api/v1/organisations/${id}/members?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`, { token: user.token }); }
    catch (e) { if (e instanceof ApiFail && e.status === 403) forbidden = true; else throw e; }
  } catch (e) {
    if (e instanceof ApiFail && (e.status === 404 || e.status === 400)) notFound();
    if (e instanceof ApiFail && e.status >= 500) return <Unavailable />;
    throw e;
  }
  return (
    <>
      <h1>Members of {org.name}</h1>
      <Flash e={q.e} m={q.m} />
      {forbidden || !page ? <p className="alert" role="alert">Only organisers of this organisation can manage its members.</p> : (<>
        <section className="card" aria-labelledby="add-h">
          <h2 id="add-h">Add a member</h2>
          <form method="post" action="/api/account/member-add">
            <input type="hidden" name="orgId" value={id} />
            <Field id="username" label="Username" pattern="[A-Za-z0-9_]{3,30}" minLength={3} maxLength={30} hint="Ask the person for their username (shown on their dashboard)." />
            <button className="primary" type="submit">Add member</button>
          </form>
        </section>
        <section aria-labelledby="list-h">
          <h2 id="list-h">Members</h2>
          <ul className="plain">
            {page.items.map((m) => (
              <li className="card" key={m.userId}>
                <strong>{m.displayName}</strong> <span className="mono">@{m.username}</span>
                <div>{m.roles.length ? m.roles.map((r) => (
                  <form key={r.id} method="post" action="/api/account/role-revoke" style={{ display: 'inline' }}>
                    <input type="hidden" name="orgId" value={id} /><input type="hidden" name="userId" value={m.userId} /><input type="hidden" name="assignmentId" value={r.id} />
                    <span className="pill">{r.role}</span> <button type="submit" className="linklike" aria-label={`Remove the ${r.role} role from ${m.displayName}`}>remove role</button>{' '}
                  </form>)) : <span className="hint">No roles</span>}</div>
                <form method="post" action="/api/account/role-grant">
                  <input type="hidden" name="orgId" value={id} /><input type="hidden" name="userId" value={m.userId} />
                  <label htmlFor={`role-${m.userId}`}>Give {m.displayName} a role: </label>
                  <select id={`role-${m.userId}`} name="role">{ORG_ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>{' '}
                  <button type="submit" className="primary">Give role</button>
                </form>
                <form method="post" action="/api/account/member-remove">
                  <input type="hidden" name="orgId" value={id} /><input type="hidden" name="userId" value={m.userId} />
                  <button type="submit" className="danger" aria-label={`Remove ${m.displayName} from the organisation`}>Remove from organisation</button>
                </form>
              </li>))}
          </ul>
          {page.nextCursor ? <p><Link href={`/organisations/${id}/members?limit=${limit}&cursor=${page.nextCursor}`} rel="next">Next page</Link></p> : null}
          {cursor ? <p><Link href={`/organisations/${id}/members?limit=${limit}`}>Back to the first page</Link></p> : null}
        </section>
      </>)}
      <p><Link href={`/organisations/${id}`}>Back to the organisation</Link></p>
    </>
  );
}
