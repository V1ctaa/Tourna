import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import './globals.css';
import { MainNav } from '@/components/ui';

export const metadata: Metadata = { title: { default: 'Global Arena', template: '%s · Global Arena' }, description: 'Tournaments, competitions, training and community.' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#main">Skip to content</a>
        <header className="site-header">
          <Link href="/" className="brand">Global Arena</Link>
          <MainNav />
        </header>
        <main id="main">{children}</main>
        <footer className="site-footer"><p>Global Arena is under development. Not every section is available yet.</p></footer>
      </body>
    </html>
  );
}
