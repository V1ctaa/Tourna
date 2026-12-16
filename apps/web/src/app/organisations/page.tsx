import Link from 'next/link';
import type { Metadata } from 'next';
import { Field, Flash, Unavailable } from '@/components/ui';
import { api, ApiFail } from '@/lib/api';
import { requireUser } from '@/lib/session';
import type { OrgSummary } from '@/lib/types';
export const metadata: Metadata = { title: 'Organisations' };

const KINDS: [string, string][] = [['club', 'Club'], ['gaming_org', 'Gaming organisation'], ['school', 'School'], ['university', 'University'], ['community', 'Community group'], ['federation', 'Federation'], ['national_association', 'National association'], ['organiser', 'Tournament organiser'], ['academy', 'Training academy'], ['corporate', 'Corporate']];

export default async function Organisations({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const user = await requireUser('/organisations');
  if (!user.ok) return <Unavailable />;
  const { me, token } = user;
  let mine: { items: OrgSummary[] };
  try { mine = await api<{ items: OrgSummary[] }>('/api/v1/organisations/mine', { token }); }
  catch (e) { if (e instanceof ApiFail && e.status >= 500) return <Unavailable />; throw e; }
  return (
    <>
      <h1>Organisations</h1>
      <Flash e={q.e} m={q.m} />
      <section aria-labelledby="mine-h">
        <h2 id="mine-h">Your organisations</h2>
        {mine.items.length ? (
          <ul className="plain">{mine.items.map((o) => (
            <li className="card" key={o.id}>
              <Link href={`/organisations/${o.id}`}>{o.name}</Link> {o.verified ? <span className="pill">verified</span> : null}
              <div>{(o.roles ?? []).map((r) => <span className="pill" key={r}>{r}</span>)}</div>
            </li>))}
          </ul>
        ) : <p>You do not belong to any organisation yet.</p>}
      </section>
      <section className="card" aria-labelledby="new-h">
        <h2 id="new-h">Create an organisation</h2>
        {!me.emailVerified ? <p className="hint">Verify your email address first; it is required to create an organisation.</p> : null}
        <form method="post" action="/api/account/org-create">
          <Field id="name" label="Name" minLength={2} maxLength={100} />
          <div className="field">
            <label htmlFor="kind">Type</label>
            <select id="kind" name="kind" required>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </div>
          <Field id="countryCode" label="Country code (optional)" required={false} pattern="[A-Za-z]{2}" maxLength={2} hint="Two letters, for example UG." />
          <button className="primary" type="submit" disabled={!me.emailVerified}>Create organisation</button>
        </form>
      </section>
    </>
  );
}
