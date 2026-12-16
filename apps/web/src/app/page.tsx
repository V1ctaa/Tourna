import Link from 'next/link';
import { redirect } from 'next/navigation';
import { sessionToken } from '@/lib/session';

export default async function Home() {
  if (await sessionToken()) redirect('/dashboard');
  return (
    <>
      <h1>Global Arena</h1>
      <p>One home for tournaments, competitions, training and community, from a weekend chess night to a full championship.</p>
      <p>The platform is being built stage by stage. Today you can create an account, secure it with two-factor authentication, and set up an organisation.</p>
      <p><Link className="button" href="/register">Create an account</Link> <Link href="/login">Sign in</Link></p>
    </>
  );
}
