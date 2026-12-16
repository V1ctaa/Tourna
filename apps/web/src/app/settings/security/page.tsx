import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import QRCode from 'qrcode';
import { Field, Flash, Unavailable } from '@/components/ui';
import { FLASH_CODES_COOKIE, MFA_SETUP_COOKIE } from '@/lib/config';
import { requireUser } from '@/lib/session';
export const metadata: Metadata = { title: 'Security' };

// Recovery codes arrive in a short-lived, path-scoped, httpOnly cookie set by the confirm route. A page cannot delete cookies, so each
// cookie carries a nonce and is rendered once per server process; after that it only says the codes were already shown.
const shownNonces = new Set<string>();

function readJson<T>(raw: string | undefined): T | null { try { return raw ? (JSON.parse(raw) as T) : null; } catch { return null; } }

export default async function Security({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const user = await requireUser('/settings/security');
  if (!user.ok) return <Unavailable />;
  const { me } = user;
  const jar = await cookies();
  const flash = readJson<{ n: string; codes: string[] }>(jar.get(FLASH_CODES_COOKIE)?.value);
  let codes: string[] | null = null, codesGone = false;
  if (flash?.n && Array.isArray(flash.codes)) { if (shownNonces.has(flash.n)) codesGone = true; else { shownNonces.add(flash.n); codes = flash.codes; } }
  const setup = !me.mfaEnabled ? readJson<{ secret: string; url: string }>(jar.get(MFA_SETUP_COOKIE)?.value) : null;
  const qr = setup ? await QRCode.toString(setup.url, { type: 'svg', margin: 1 }) : null;

  return (
    <>
      <h1>Security</h1>
      <Flash e={q.e} m={q.m} />
      <section className="card" aria-labelledby="mfa-h">
        <h2 id="mfa-h">Two-factor authentication</h2>
        {codes ? (
          <div role="status">
            <p><strong>Save your recovery codes now.</strong> Each works once if you lose your device. They are shown only this one time.</p>
            <ul className="codes" aria-label="Recovery codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
          </div>
        ) : null}
        {codesGone ? <p className="notice" role="status">Your recovery codes were already shown. Generate new ones below if you need them.</p> : null}

        {me.mfaEnabled ? (<>
          <p>Two-factor authentication is <strong>on</strong>.</p>
          <h3>Generate new recovery codes</h3>
          <form method="post" action="/api/account/mfa-recovery">
            <Field id="code" label="Current authenticator code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} />
            <button className="primary" type="submit">Generate new recovery codes</button>
          </form>
          <h3>Turn off two-factor authentication</h3>
          <form method="post" action="/api/account/mfa-disable">
            <Field id="password" label="Password" type="password" autoComplete="current-password" maxLength={200} />
            <Field id="code" label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" required={false} pattern="[0-9]{6}" maxLength={6} />
            <Field id="recoveryCode" label="Or a recovery code" autoComplete="off" required={false} maxLength={32} />
            <button className="danger" type="submit">Turn off</button>
          </form>
        </>) : setup && qr ? (<>
          <p>Scan this code with an authenticator app, or type the key by hand, then enter the 6-digit code it shows.</p>
          <div className="qr" role="img" aria-label="QR code for your authenticator app" dangerouslySetInnerHTML={{ __html: qr }} />
          <p>Key: <code className="mono">{setup.secret}</code></p>
          <form method="post" action="/api/account/mfa-confirm">
            <Field id="code" label="6-digit code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} />
            <button className="primary" type="submit">Turn on two-factor authentication</button>
          </form>
        </>) : (<>
          <p>Add a second step to sign-in using an authenticator app. {me.emailVerified ? '' : 'Verify your email first.'}</p>
          <form method="post" action="/api/account/mfa-setup"><button className="primary" type="submit" disabled={!me.emailVerified}>Set up two-factor authentication</button></form>
        </>)}
      </section>
    </>
  );
}
