import Link from 'next/link';
import { cookies } from 'next/headers';
import { SESSION_COOKIE } from '@/lib/config';
import { NAV } from '@/lib/nav';
import { errorText, noticeText } from '@/lib/messages';

export function Field(p: { id: string; label: string; type?: string; autoComplete?: string; required?: boolean; hint?: string; inputMode?: 'numeric' | 'text'; pattern?: string; minLength?: number; maxLength?: number; defaultValue?: string }) {
  return (
    <div className="field">
      <label htmlFor={p.id}>{p.label}</label>
      <input id={p.id} name={p.id} type={p.type ?? 'text'} autoComplete={p.autoComplete} required={p.required ?? true} inputMode={p.inputMode}
        pattern={p.pattern} minLength={p.minLength} maxLength={p.maxLength} defaultValue={p.defaultValue} aria-describedby={p.hint ? `${p.id}-hint` : undefined} />
      {p.hint ? <p className="hint" id={`${p.id}-hint`}>{p.hint}</p> : null}
    </div>
  );
}

export function Flash({ e, m }: { e?: unknown; m?: unknown }) {
  const err = errorText(e), note = noticeText(m);
  return (<>
    {err ? <p className="alert" role="alert">{err}</p> : null}
    {note ? <p className="notice" role="status">{note}</p> : null}
  </>);
}

export async function MainNav() {
  const signedIn = !!(await cookies()).get(SESSION_COOKIE)?.value;
  return (
    <nav aria-label="Main" className="nav">
      <ul>
        {NAV.map((i) => {
          if (i.auth && !signedIn) return null;
          return (
            <li key={i.key}>
              {i.href
                ? <Link href={i.href}>{i.label}</Link>
                : <span className="disabled" aria-disabled="true" title={`Planned for Stage ${i.stage}`}>{i.label}<span className="sr-only"> (not available yet, planned for stage {i.stage})</span></span>}
            </li>
          );
        })}
      </ul>
      <ul className="account">
        {signedIn ? (<>
          <li><Link href="/settings/profile">Profile</Link></li>
          <li><Link href="/settings/security">Security</Link></li>
          <li><Link href="/settings/privacy">Privacy</Link></li>
          <li><form method="post" action="/api/session/logout"><button type="submit" className="linklike">Sign out</button></form></li>
        </>) : (<>
          <li><Link href="/login">Sign in</Link></li>
          <li><Link href="/register">Register</Link></li>
        </>)}
      </ul>
    </nav>
  );
}

/** Server-rendered notice for when the API cannot be reached, so it works without client-side JavaScript. */
export function Unavailable() {
  return (<>
    <h1>Temporarily unavailable</h1>
    <p role="alert" className="alert">This page cannot load right now because the service is temporarily unavailable. Please try again in a moment.</p>
  </>);
}

/** Shown on administrator pages when the API refuses: explains why in plain words and, for the two-factor case, where to fix it. */
export function AdminDenied({ code }: { code: string }) {
  return (<>
    <h1>Administrator tools</h1>
    {code === 'mfa_required'
      ? <p className="alert" role="alert">{errorText('mfa_required')} <Link href="/settings/security">Open security settings</Link></p>
      : <p className="alert" role="alert">You need to be a platform administrator to use this page.</p>}
  </>);
}
