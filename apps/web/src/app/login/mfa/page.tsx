import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { Field, Flash } from '@/components/ui';
import { MFA_COOKIE } from '@/lib/config';
export const metadata: Metadata = { title: 'Two-factor code' };

export default async function LoginMfa({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  if (!(await cookies()).get(MFA_COOKIE)?.value) redirect('/login');
  const q = await searchParams;
  return (
    <>
      <h1>Two-factor authentication</h1>
      <Flash e={q.e} />
      <p>Enter the 6-digit code from your authenticator app.</p>
      <form method="post" action="/api/session/mfa">
        <input type="hidden" name="next" value={q.next ?? ''} />
        <Field id="code" label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" required={false} pattern="[0-9]{6}" maxLength={6} />
        <p className="hint">Lost your device? Use one of your recovery codes instead:</p>
        <Field id="recoveryCode" label="Recovery code" autoComplete="off" required={false} maxLength={32} hint="Each recovery code works once." />
        <button className="primary" type="submit">Continue</button>
      </form>
    </>
  );
}
