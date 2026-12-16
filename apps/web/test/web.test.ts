// End-to-end tests of the web app over HTTP (no browser is available in the build environment: these check what the server sends,
// the cookies it sets and the redirects it makes. Visual rendering and client-side behaviour are NOT covered).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { base32Decode, hotp } from '../../../backend/identity/src/totp.ts';
import { API, Browser, closeDb, db, inputs, newUser, nowCounter, outboxToken, readable, register, uniq, verify, WEB } from './helpers.ts';

after(closeDb);

test('public pages: semantic structure, labelled fields, skip link, one h1, security headers, no framework banner', async () => {
  const b = new Browser();
  for (const path of ['/', '/login', '/register']) {
    const r = await b.get(path); assert.equal(r.status, 200, path);
    assert.match(r.text, /<html lang="en"/); assert.match(r.text, /class="skip" href="#main"/); assert.match(r.text, /<main id="main"/);
    assert.equal((r.text.match(/<h1\b/g) ?? []).length, 1, `${path} has exactly one h1`);
    for (const tag of inputs(r.text)) { const id = /\bid="([^"]+)"/.exec(tag)?.[1]; assert.ok(id, `input without id on ${path}: ${tag}`); assert.match(r.text, new RegExp(`<label[^>]*for="${id}"`), `label for ${id} on ${path}`); }
    for (const f of r.text.matchAll(/<form\b[^>]*>/g)) assert.match(f[0], /method="post"/i);
    assert.match(r.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-powered-by'), null);
  }
});

test('registration: sets an httpOnly SameSite=Lax session cookie; the dashboard shows the account; the token never appears in any page', async () => {
  const b = new Browser(); const u = await register(b);
  const sc = u.res.setCookies.find((x) => x.startsWith('arena_session='))!;
  assert.match(sc, /HttpOnly/i); assert.match(sc, /SameSite=lax/i); assert.match(sc, /Path=\//); assert.match(sc, /Expires=/i);
  const token = b.cookie('arena_session')!;
  assert.ok(token && token.length >= 40, 'a real session token was stored');
  const page = await b.get('/dashboard'); assert.equal(page.status, 200);
  const text = readable(page.text);
  assert.match(text, new RegExp(`Welcome, ${u.displayName}`)); assert.match(text, /not verified/); assert.match(text, /<span class="pill">player<\/span>/);
  assert.ok(!page.text.includes(token), 'the session token is never rendered into a page');
  assert.match(page.headers.get('cache-control') ?? '', /no-store/, 'signed-in pages are not cached');
  assert.equal((await new Browser().get('/dashboard')).status === 200, false, 'and are not served to anonymous visitors');
});

test('output is escaped: markup in a display name cannot become HTML', async () => {
  const b = new Browser(); const evil = '<img src=x onerror=alert(1)>';
  await register(b, { displayName: evil });
  const page = await b.get('/dashboard');
  assert.ok(!page.text.includes(evil), 'raw markup must not appear'); assert.match(readable(page.text), /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('CSRF: state-changing requests need a same-site Origin; a foreign or missing Origin is refused and nothing happens', async () => {
  const before = (await db.query('SELECT count(*)::int n FROM users')).rows[0].n;
  const form = newUser();
  for (const origin of [null, 'https://evil.example', 'null']) {
    const r = await new Browser().post('/api/session/register', form, origin);
    assert.equal(r.status, 403, `origin ${origin}`);
  }
  assert.equal((await db.query('SELECT count(*)::int n FROM users')).rows[0].n, before, 'no account was created');
  const b = new Browser(); await register(b);
  assert.equal((await b.post('/api/session/logout', {}, 'https://evil.example')).status, 403, 'cross-site logout refused');
  assert.equal((await b.get('/dashboard')).status, 200, 'still signed in');
});

test('sign-in: wrong password and unknown email look the same; no cookie is set; messages come from a fixed list', async () => {
  const u = await (async () => { const b = new Browser(); return register(b); })();
  const a = new Browser(); const wrong = await a.post('/api/session/login', { email: u.email, password: 'definitely-wrong-1' });
  const unknown = await new Browser().post('/api/session/login', { email: `nobody${uniq()}@example.com`, password: 'definitely-wrong-1' });
  assert.equal(wrong.location, '/login?e=invalid_credentials'); assert.equal(unknown.location, wrong.location);
  assert.equal(wrong.setCookies.filter((c) => c.startsWith('arena_session=')).length, 0); assert.equal(a.cookie('arena_session'), undefined);
  assert.match((await a.browse(wrong.location!)).text, /Email or password is incorrect/);
  const evil = await a.get('/login?e=%3Cscript%3Ealert(1)%3C/script%3E&m=nonsense');
  assert.ok(!evil.text.includes('<script>alert'), 'URL text is never reflected'); assert.match(evil.text, /Something went wrong/); assert.ok(!/class="notice"/.test(evil.text));
});

test('open redirects are impossible: only same-site relative destinations are honoured after sign-in', async () => {
  const u = await register(new Browser());
  for (const next of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '']) {
    const r = await new Browser().post('/api/session/login', { email: u.email, password: u.password, next });
    assert.equal(r.location, '/dashboard', `next=${next}`);
  }
  assert.equal((await new Browser().post('/api/session/login', { email: u.email, password: u.password, next: '/organisations' })).location, '/organisations');
});

test('protected pages redirect to sign-in (remembering the page); dead sessions are cleared and explained', async () => {
  const anon = new Browser();
  for (const p of ['/dashboard', '/settings/security', '/organisations']) {
    const r = await anon.get(p); assert.ok([302, 303, 307].includes(r.status), `${p} ${r.status}`); assert.equal(r.location, `/login?next=${encodeURIComponent(p)}`);
  }
  const b = new Browser(); await register(b);
  const token = b.cookie('arena_session')!;
  await fetch(`${API}/api/v1/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });   // session revoked server-side
  const r = await b.get('/dashboard'); assert.equal(r.location, '/api/session/expired?next=%2Fdashboard');
  const e = await b.get(r.location!); assert.equal(e.location, '/login?e=session_expired&next=%2Fdashboard'); assert.equal(b.cookie('arena_session'), undefined, 'cookie cleared');
  assert.match((await b.get(e.location!)).text, /Your session has ended/);
});

test('sign-out revokes the session on the API and clears the cookie', async () => {
  const b = new Browser(); await register(b); const token = b.cookie('arena_session')!;
  assert.equal((await fetch(`${API}/api/v1/users/me`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
  const r = await b.post('/api/session/logout'); assert.equal(r.location, '/login?m=signed_out'); assert.equal(b.cookie('arena_session'), undefined);
  assert.equal((await fetch(`${API}/api/v1/users/me`, { headers: { authorization: `Bearer ${token}` } })).status, 401, 'token is dead on the server');
});

test('email verification: opening the link changes nothing; pressing the button verifies; bad and missing tokens are handled', async () => {
  const b = new Browser(); const u = await register(b); const token = await outboxToken(u.email);
  const page = await new Browser().get(`/verify-email?token=${token}`);
  assert.equal(page.status, 200); assert.match(page.text, /Confirm email address/);
  assert.equal((await db.query('SELECT email_verified_at FROM users WHERE lower(email) = $1', [u.email])).rows[0].email_verified_at, null, 'a GET must not verify (link scanners follow links)');
  assert.equal((await new Browser().post('/api/account/verify-email', { token: 'A'.repeat(43) })).location, '/verify-email?e=invalid_token');
  assert.match((await new Browser().get('/verify-email?e=invalid_token')).text, /invalid or has expired/);
  assert.match((await new Browser().get('/verify-email')).text, /missing its token/);
  const ok = await b.post('/api/account/verify-email', { token }); assert.equal(ok.location, '/dashboard?m=verified');
  assert.notEqual((await db.query('SELECT email_verified_at FROM users WHERE lower(email) = $1', [u.email])).rows[0].email_verified_at, null);
  assert.match((await b.get('/dashboard?m=verified')).text, /Your email address is verified/);
  assert.equal((await new Browser().post('/api/account/verify-email', { token })).location, '/verify-email?e=invalid_token', 'single use');
});

test('resend verification needs a session and queues another email', async () => {
  const b = new Browser(); const u = await register(b);
  const n = async () => (await db.query('SELECT count(*)::int n FROM email_outbox WHERE to_email = $1', [u.email])).rows[0].n;
  const before = await n();
  assert.equal((await b.post('/api/account/resend-verification')).location, '/dashboard?m=verification_sent');
  assert.equal(await n(), before + 1);
  assert.equal((await new Browser().post('/api/account/resend-verification')).location, '/login');
});

test('two-factor, end to end: setup (QR + key), confirm (recovery codes shown once), sign-in with a code, with a recovery code, then turn off', async () => {
  const b = new Browser(); const u = await register(b); await verify(b, u.email);
  assert.match((await b.get('/settings/security')).text, /Set up two-factor authentication/);
  const setup = await b.post('/api/account/mfa-setup'); assert.equal(setup.location, '/settings/security');
  const sc = setup.setCookies.find((c) => c.startsWith('arena_mfa_setup='))!; assert.match(sc, /HttpOnly/i); assert.match(sc, /Path=\/settings\/security/);
  const page = await b.get('/settings/security');
  assert.match(page.text, /<svg/); assert.match(page.text, /role="img" aria-label="QR code/);
  const secretB32 = /Key: <code[^>]*>([A-Z2-7]+)<\/code>/.exec(page.text)![1];
  const secret = base32Decode(secretB32);
  assert.equal((await b.post('/api/account/mfa-confirm', { code: '000000' })).location, '/settings/security?e=invalid_code');
  const confirm = await b.post('/api/account/mfa-confirm', { code: hotp(secret, nowCounter()) });
  assert.equal(confirm.location, '/settings/security?m=mfa_enabled');
  const first = await b.get('/settings/security?m=mfa_enabled');
  const codes = [...first.text.matchAll(/<li>([A-Z2-7]{5}-[A-Z2-7]{5})<\/li>/g)].map((m) => m[1]);
  assert.equal(codes.length, 10); assert.match(first.text, /shown only this one time/);
  const second = await b.get('/settings/security'); assert.equal([...second.text.matchAll(/[A-Z2-7]{5}-[A-Z2-7]{5}/g)].length, 0, 'recovery codes are not shown again'); assert.match(second.text, /already shown/);
  assert.match(second.text, /two-factor authentication is <strong>on/i);

  // sign out, then sign in again: password alone only reaches the code step
  await b.post('/api/session/logout');
  const login = await b.post('/api/session/login', { email: u.email, password: u.password });
  assert.equal(login.location, '/login/mfa'); assert.equal(b.cookie('arena_session'), undefined);
  const mc = login.setCookies.find((c) => c.startsWith('arena_mfa='))!; assert.match(mc, /HttpOnly/i); assert.match(mc, /Max-Age=300/i);
  assert.match((await b.get('/login/mfa')).text, /Authenticator code/);
  assert.equal((await b.post('/api/session/mfa', { code: '123456' })).location, '/login/mfa?e=invalid_code');
  assert.match((await b.get('/login/mfa?e=invalid_code')).text, /That code is not valid/);
  const good = await b.post('/api/session/mfa', { code: hotp(secret, nowCounter() + 1) });
  assert.equal(good.location, '/dashboard'); assert.ok(b.cookie('arena_session')); assert.equal(b.cookie('arena_mfa'), undefined, 'challenge cookie cleared');
  assert.equal((await new Browser().get('/login/mfa')).location, '/login', 'the code page needs a pending challenge');

  // lost device: a recovery code works once
  await b.post('/api/session/logout');
  await b.post('/api/session/login', { email: u.email, password: u.password });
  assert.equal((await b.post('/api/session/mfa', { recoveryCode: codes[0].toLowerCase() })).location, '/dashboard');
  await b.post('/api/session/logout');
  await b.post('/api/session/login', { email: u.email, password: u.password });
  assert.equal((await b.post('/api/session/mfa', { recoveryCode: codes[0] })).location, '/login/mfa?e=invalid_code', 'a recovery code cannot be reused');
  assert.equal((await b.post('/api/session/mfa', { recoveryCode: codes[1] })).location, '/dashboard');

  // turning it off needs the password and a second factor
  assert.equal((await b.post('/api/account/mfa-disable', { password: 'wrong-password-1', recoveryCode: codes[2] })).location, '/settings/security?e=invalid_credentials');
  assert.equal((await b.post('/api/account/mfa-disable', { password: u.password, recoveryCode: codes[2] })).location, '/settings/security?m=mfa_disabled');
  assert.match((await b.get('/settings/security')).text, /Set up two-factor authentication/);
  await b.post('/api/session/logout');
  assert.equal((await b.post('/api/session/login', { email: u.email, password: u.password })).location, '/dashboard', 'password-only again');
});

test('two-factor setup needs a verified email and the disabled button says so', async () => {
  const b = new Browser(); await register(b);
  const page = await b.get('/settings/security');
  assert.match(page.text, /<button[^>]*disabled[^>]*>Set up two-factor authentication/); assert.match(page.text, /Verify your email first/);
  assert.equal((await b.post('/api/account/mfa-setup')).location, '/settings/security?e=email_not_verified');
});

test('organisations: unverified users are blocked with a clear message; verified users create one and see it; the public page needs no sign-in', async () => {
  const b = new Browser(); const u = await register(b);
  assert.equal((await b.post('/api/account/org-create', { name: `Early ${uniq()}`, kind: 'club' })).location, '/organisations?e=email_not_verified');
  assert.match((await b.get('/organisations?e=email_not_verified')).text, /Verify your email address first/);
  await verify(b, u.email);
  const name = `Kampala Chess ${uniq()}`;
  const made = await b.post('/api/account/org-create', { name, kind: 'club', countryCode: 'ug' });
  assert.match(made.location!, /^\/organisations\/[0-9a-f-]{36}$/);
  const page = await b.get(made.location!); assert.equal(page.status, 200); assert.match(page.text, new RegExp(name)); assert.match(page.text, /Members<\/dt><dd>1</);
  const list = await b.get('/organisations'); assert.match(list.text, new RegExp(name)); assert.match(list.text, /organiser/);
  const anon = await new Browser().get(made.location!); assert.equal(anon.status, 200, 'public page'); assert.ok(!/Sign out/.test(anon.text));
  assert.equal((await b.post('/api/account/org-create', { name, kind: 'club' })).location, '/organisations?e=organisation_name_taken');
  assert.equal((await new Browser().get('/organisations/not-a-uuid')).status, 404);
  assert.equal((await new Browser().get(`/organisations/${randomUUID()}`)).status, 404);
});

test('navigation: every section of the blueprint menu is present; unbuilt ones are visibly disabled, not links; account links follow sign-in state', async () => {
  const b = new Browser(); const anon = await b.get('/login');
  assert.match(anon.text, /href="\/login"/); assert.match(anon.text, /href="\/register"/); assert.ok(!/href="\/dashboard"/.test(anon.text.replace(/<main[\s\S]*<\/main>/, '')), 'no dashboard link when signed out');
  await register(b);
  const page = await b.get('/dashboard');
  for (const label of ['Dashboard', 'Tournaments', 'Games', 'Live Matches', 'Teams &amp; Players', 'Training Academy', 'Rankings', 'Professional', 'Events &amp; Schedule', 'Payments', 'Community', 'Rules Library', 'AI Assistant'])
    assert.ok(page.text.includes(label), `menu has ${label}`);
  assert.match(page.text, /<span class="disabled" aria-disabled="true" title="Planned for Stage 3">Tournaments/);
  assert.ok(!/<a [^>]*>Tournaments<\/a>/.test(page.text), 'unbuilt sections are not links');
  assert.match(page.text, /<a [^>]*href="\/dashboard"[^>]*>Dashboard<\/a>/); assert.match(page.text, /Sign out/); assert.match(page.text, /href="\/settings\/security"/);
});

test('when the API is unreachable: sign-in says so plainly; signed-in pages show a generic error with no technical detail', async () => {
  const DEAD = process.env.DEAD_WEB_URL!;
  const post = (path: string, form: Record<string, string>, cookie?: string) => fetch(DEAD + path, { method: 'POST', redirect: 'manual', headers: { origin: DEAD, 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(form).toString() });
  const login = await post('/api/session/login', { email: 'a@example.com', password: 'whatever-long-1' });
  assert.equal(login.status, 303); assert.equal(new URL(login.headers.get('location')!, DEAD).search, '?e=api_unreachable');
  const msg = await (await fetch(DEAD + '/login?e=api_unreachable')).text();
  assert.match(msg, /temporarily unavailable/);
  const dash = await fetch(DEAD + '/dashboard', { headers: { cookie: 'arena_session=' + 'x'.repeat(43) }, redirect: 'manual' });
  const body = await dash.text();
  assert.match(body, /temporarily unavailable/, 'a server-rendered message that works without JavaScript'); assert.ok(!/__next_error__/.test(body), 'not the framework error shell');
  for (const leak of ['ECONNREFUSED', 'fetch failed', 'ApiFail', '127.0.0.1:1', 'at Object.', 'node_modules']) assert.ok(!body.includes(leak), `must not leak "${leak}"`);
  assert.equal((await fetch(DEAD + '/login')).status, 200, 'pages that need no API still work');
});
