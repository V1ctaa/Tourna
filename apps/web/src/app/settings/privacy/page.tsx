import type { Metadata } from 'next';
import { Field, Flash, Unavailable } from '@/components/ui';
import { requireUser } from '@/lib/session';
export const metadata: Metadata = { title: 'Privacy' };

export default async function Privacy({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const user = await requireUser('/settings/privacy');
  if (!user.ok) return <Unavailable />;
  const { me } = user;
  return (
    <>
      <h1>Privacy</h1>
      <Flash e={q.e} m={q.m} />
      <section className="card" aria-labelledby="exp-h">
        <h2 id="exp-h">Download your data</h2>
        <p>Get a copy of the personal data we hold about you (profile, roles, organisations, sign-in history and your activity log). Passwords, session tokens and two-factor secrets are never included.</p>
        <p><a className="button" href="/api/account/export" download>Download my data (JSON)</a></p>
      </section>
      <section className="card" aria-labelledby="del-h">
        <h2 id="del-h">Delete your account</h2>
        <p>This removes your name, email, profile and sign-in access and cannot be undone. Results and records you took part in stay, but no longer name you. Security logs are kept, as they must be, without your personal details.</p>
        <p className="hint">If you are the only organiser of an organisation, make someone else an organiser first.</p>
        <form method="post" action="/api/account/delete">
          <Field id="password" label="Your password" type="password" autoComplete="current-password" maxLength={200} />
          {me.mfaEnabled ? (<>
            <Field id="code" label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" required={false} pattern="[0-9]{6}" maxLength={6} />
            <Field id="recoveryCode" label="Or a recovery code" autoComplete="off" required={false} maxLength={32} />
          </>) : null}
          <button className="danger" type="submit">Delete my account permanently</button>
        </form>
      </section>
    </>
  );
}
