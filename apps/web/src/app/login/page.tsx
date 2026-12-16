import Link from 'next/link';
import type { Metadata } from 'next';
import { Field, Flash } from '@/components/ui';
import { safeNext } from '@/lib/http';
export const metadata: Metadata = { title: 'Sign in' };

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  return (
    <>
      <h1>Sign in</h1>
      <Flash e={q.e} m={q.m} />
      <form method="post" action="/api/session/login">
        <input type="hidden" name="next" value={safeNext(q.next, '')} />
        <Field id="email" label="Email" type="email" autoComplete="email" maxLength={254} />
        <Field id="password" label="Password" type="password" autoComplete="current-password" maxLength={200} />
        <button className="primary" type="submit">Sign in</button>
      </form>
      <p>New here? <Link href="/register">Create an account</Link></p>
    </>
  );
}
