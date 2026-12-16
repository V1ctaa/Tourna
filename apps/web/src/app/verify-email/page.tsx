import type { Metadata } from 'next';
import { Flash } from '@/components/ui';
export const metadata: Metadata = { title: 'Verify your email', robots: { index: false } };

// The emailed link opens this page. Opening it changes nothing (mail scanners and link previews follow links);
// the address is verified only when the person presses the button, which sends a POST.
export default async function VerifyEmail({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const token = typeof q.token === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(q.token) ? q.token : null;
  return (
    <>
      <h1>Verify your email</h1>
      <Flash e={q.e} />
      {token ? (
        <form method="post" action="/api/account/verify-email">
          <input type="hidden" name="token" value={token} />
          <p>Press the button to confirm this email address.</p>
          <button className="primary" type="submit">Confirm email address</button>
        </form>
      ) : <p role="alert" className="alert">This link is missing its token. Open the link from your email again, or request a new one from your dashboard.</p>}
    </>
  );
}
