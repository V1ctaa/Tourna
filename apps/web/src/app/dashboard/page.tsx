import Link from 'next/link';
import type { Metadata } from 'next';
import { Flash, Unavailable } from '@/components/ui';
import { requireUser } from '@/lib/session';
export const metadata: Metadata = { title: 'Dashboard' };

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const user = await requireUser('/dashboard');
  if (!user.ok) return <Unavailable />;
  const { me } = user;
  const platformRoles = me.roles.filter((r) => !r.scopeId);
  const orgRoles = me.roles.filter((r) => r.scopeId);
  const isOrganiser = me.roles.some((r) => r.role === 'organiser');
  return (
    <>
      <h1>Welcome, {me.profile.displayName}</h1>
      <Flash e={q.e} m={q.m} />
      {me.guardianConsent === 'pending' ? (
        <section className="card" aria-labelledby="guard-h">
          <h2 id="guard-h">Waiting for your parent or guardian</h2>
          <p>Because you are under 18, your parent or guardian must approve your account. Until they do, your profile stays private and some features are limited.</p>
          <form method="post" action="/api/account/guardian-resend"><button className="primary" type="submit">Send the approval request again</button></form>
        </section>
      ) : null}
      {me.roles.some((r) => r.role === 'platform_admin' && !r.scopeId) ? (
        <section className="card" aria-labelledby="adm-h">
          <h2 id="adm-h">Administrator tools</h2>
          {me.mfaEnabled ? <p><Link href="/admin">Open administrator tools</Link></p> : <p className="alert" role="alert">Locked until you turn on two-factor authentication. <Link href="/settings/security">Open security settings</Link></p>}
        </section>
      ) : null}
      {!me.emailVerified ? (
        <section className="card" aria-labelledby="verify-h">
          <h2 id="verify-h">Verify your email</h2>
          <p>Verify <strong>{me.email}</strong> to create organisations and turn on two-factor authentication.</p>
          <form method="post" action="/api/account/resend-verification"><button className="primary" type="submit">Send a new verification email</button></form>
        </section>
      ) : null}
      <section className="card" aria-labelledby="acct-h">
        <h2 id="acct-h">Your account</h2>
        <dl>
          <dt>Username</dt><dd>{me.profile.username}</dd>
          <dt>Email</dt><dd>{me.email} {me.emailVerified ? <span className="pill">verified</span> : <span className="pill">not verified</span>}</dd>
          <dt>Two-factor</dt><dd>{me.mfaEnabled ? <span className="pill">on</span> : <span className="pill">off</span>} <Link href="/settings/security">Manage</Link></dd>
          <dt>Profile visibility</dt><dd>{me.profile.visibility} <Link href="/settings/profile">Edit profile</Link></dd>
          <dt>Roles</dt><dd>{platformRoles.length ? platformRoles.map((r) => <span className="pill" key={r.id}>{r.role}</span>) : 'none'}{orgRoles.map((r) => <span className="pill" key={r.id}>{r.role} (organisation)</span>)}</dd>
        </dl>
      </section>
      <section className="card" aria-labelledby="org-h">
        <h2 id="org-h">{isOrganiser ? 'Your organisations' : 'Organisations'}</h2>
        <p><Link href="/organisations">{isOrganiser ? 'Manage organisations' : 'View or create organisations'}</Link></p>
      </section>
      <section className="card" aria-labelledby="soon-h">
        <h2 id="soon-h">Coming next</h2>
        <p>Tournaments, games and rules, live matches, teams, training and rankings are planned. They appear in the menu as unavailable until they are built.</p>
      </section>
    </>
  );
}
