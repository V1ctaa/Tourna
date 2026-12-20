import Link from 'next/link';
import type { Metadata } from 'next';
import { AdminDenied, Field, Flash, Unavailable } from '@/components/ui';
import { api, ApiFail } from '@/lib/api';
import { isUuid } from '@/lib/ids';
import { requireUser } from '@/lib/session';
export const metadata: Metadata = { title: 'Organisations · Administrator' };

interface Org { id: string; name: string; kind: string; countryCode: string | null; verified: boolean; memberCount: number }

export default async function AdminOrganisations({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const user = await requireUser('/admin/organisations');
  if (!user.ok) return <Unavailable />;
  const text = (q.q ?? '').slice(0, 100); const show = q.show === 'all' ? 'all' : 'unverified'; const cursor = q.cursor && isUuid(q.cursor) ? q.cursor : '';
  const params = new URLSearchParams({ limit: '20' }); if (text) params.set('q', text); if (show === 'unverified') params.set('verified', 'false'); if (cursor) params.set('cursor', cursor);
  let data: { items: Org[]; nextCursor: string | null };
  try { data = await api(`/api/v1/admin/organisations?${params}`, { token: user.token }); }
  catch (e) { if (e instanceof ApiFail && e.status === 403) return <AdminDenied code={e.code} />; if (e instanceof ApiFail && e.status >= 500) return <Unavailable />; throw e; }
  const back = `/admin/organisations?${new URLSearchParams({ ...(text ? { q: text } : {}), show })}`;
  return (
    <>
      <h1>Organisations</h1>
      <Flash e={q.e} m={q.m} />
      <form method="get" action="/admin/organisations" role="search">
        <Field id="q" label="Name starts with" required={false} maxLength={100} defaultValue={text} />
        <div className="field"><label htmlFor="show">Show</label><select id="show" name="show" defaultValue={show}><option value="unverified">Not yet verified</option><option value="all">All</option></select></div>
        <button className="primary" type="submit">Search</button>
      </form>
      <ul className="plain">
        {data.items.map((o) => (
          <li className="card" key={o.id}>
            <Link href={`/organisations/${o.id}`}>{o.name}</Link> <span className="pill">{o.kind.replace(/_/g, ' ')}</span> {o.verified ? <span className="pill">verified</span> : null}
            <div className="hint">{o.memberCount} member(s){o.countryCode ? ` · ${o.countryCode}` : ''}</div>
            {!o.verified ? (<form method="post" action="/api/account/admin-org-verify"><input type="hidden" name="orgId" value={o.id} /><input type="hidden" name="back" value={back} /><button className="primary" type="submit" aria-label={`Verify ${o.name}`}>Verify</button></form>) : null}
          </li>))}
      </ul>
      {data.items.length === 0 ? <p>Nothing to show.</p> : null}
      {data.nextCursor ? <p><Link rel="next" href={`/admin/organisations?${new URLSearchParams({ ...(text ? { q: text } : {}), show, cursor: data.nextCursor })}`}>Next page</Link></p> : null}
      <p><Link href="/admin">Back to administrator tools</Link></p>
    </>
  );
}
