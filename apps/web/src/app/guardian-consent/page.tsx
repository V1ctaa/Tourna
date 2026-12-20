import type { Metadata } from 'next';
import { Flash, Unavailable } from '@/components/ui';
import { api, ApiFail } from '@/lib/api';
export const metadata: Metadata = { title: 'Parent or guardian approval', robots: { index: false } };

// Opening the emailed link only READS (it shows the young person's display name). Approving or declining happens when a button is pressed (POST).
export default async function GuardianConsent({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  if (q.m) return (<><h1>Parent or guardian approval</h1><Flash m={q.m} /></>);
  const token = typeof q.token === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(q.token) ? q.token : null;
  let child: string | null = null; let invalid = !token && !q.e;
  if (token) {
    try { child = (await api<{ childDisplayName: string }>('/api/v1/guardian-consent/lookup', { method: 'POST', body: { token } })).childDisplayName; }
    catch (e) { if (e instanceof ApiFail && e.status < 500) invalid = true; else return <Unavailable />; }
  }
  return (
    <>
      <h1>Parent or guardian approval</h1>
      <Flash e={invalid ? 'invalid_guardian' : q.e} />
      {child && token ? (<>
        <p><strong>{child}</strong> registered on Global Arena and gave this address as their parent or guardian. Because they are under 18, their account stays limited until you decide.</p>
        <p>If you do not know this person, choose Decline.</p>
        <form method="post" action="/api/account/guardian-decision">
          <input type="hidden" name="token" value={token} />
          <button className="primary" type="submit" name="decision" value="approve">Approve the account</button>{' '}
          <button className="danger" type="submit" name="decision" value="decline">Decline</button>
        </form>
      </>) : null}
    </>
  );
}
