import Link from 'next/link';
import type { Metadata } from 'next';
import { Field, Flash } from '@/components/ui';
export const metadata: Metadata = { title: 'Create an account' };

export default async function Register({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  return (
    <>
      <h1>Create an account</h1>
      <Flash e={q.e} />
      <form method="post" action="/api/session/register">
        <Field id="displayName" label="Display name" autoComplete="name" maxLength={80} />
        <Field id="username" label="Username" autoComplete="username" pattern="[A-Za-z0-9_]{3,30}" minLength={3} maxLength={30} hint="3-30 letters, digits or underscores." />
        <Field id="email" label="Email" type="email" autoComplete="email" maxLength={254} />
        <Field id="password" label="Password" type="password" autoComplete="new-password" minLength={10} maxLength={200} hint="At least 10 characters." />
        <Field id="dateOfBirth" label="Date of birth (optional)" type="date" required={false} hint="Used for age-appropriate protections." />
        <Field id="guardianEmail" label="Parent or guardian's email (only if you are under 18)" type="email" required={false} maxLength={254} hint="If you are under 18 we ask them to approve your account. Your account stays limited until they do." />
        <button className="primary" type="submit">Create account</button>
      </form>
      <p>Already registered? <Link href="/login">Sign in</Link></p>
    </>
  );
}
