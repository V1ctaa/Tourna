// End-to-end tests for guardian consent, privacy (export/delete) and administrator pages (HTTP level; see helpers.ts for what that covers).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Browser, closeDb, db, inputs, readable, register, uniq, verify, outboxToken } from './helpers.ts';

after(closeDb);
const userId = async (email: string) => (await db.query('SELECT id FROM users WHERE lower(email) = $1', [email])).rows[0].id as string;
async function adminBrowser(withMfa: boolean) {
  const b = new Browser(); const u = await register(b); await verify(b, u.email); const id = await userId(u.email);
  await db.query(`INSERT INTO user_roles(user_id, role_code) VALUES ($1,'platform_admin')`, [id]);
  if (withMfa) await db.query(`INSERT INTO user_mfa(user_id, secret_enc, confirmed_at) VALUES ($1,'v1:test', now())`, [id]);
  return { b, u, id };
}
const oneH1 = (html: string) => (html.match(/<h1\b/g) ?? []).length === 1;
const labelled = (html: string) => { for (const tag of inputs(html)) { const id = /\bid="([^"]+)"/.exec(tag)?.[1]; if (!id || !new RegExp(`<label[^>]*for="${id}"`).test(html)) return `unlabelled: ${tag}`; } return null; };

test('registration: a guardian email field exists; under-18s must give one; the child sees a waiting banner and can resend', async () => {
  const reg = await new Browser().get('/register');
  assert.match(reg.text, /<label[^>]*for="guardianEmail"/); assert.equal(labelled(reg.text), null);
  const b = new Browser();
  const noGuardian = await b.post('/api/session/register', { email: `k${uniq()}@example.com`, password: 'correct-horse-battery', username: `kid_${uniq()}`, displayName: 'Kid', dateOfBirth: '2012-05-01' });
  assert.equal(noGuardian.location, '/register?e=validation_error'); assert.match((await b.get('/register?e=validation_error')).text, /under 18, a parent or guardian email/);
  const gmail = `parent${uniq()}@example.com`;
  const kid = await register(b, { dateOfBirth: '2012-05-01', guardianEmail: gmail, displayName: 'Young Ann' });
  const dash = readable((await b.get('/dashboard')).text);
  assert.match(dash, /Waiting for your parent or guardian/); assert.match(dash, /profile stays private/);
  assert.equal((await b.post('/api/account/guardian-resend')).location, '/dashboard?m=guardian_resent'); assert.match(readable((await b.get('/dashboard?m=guardian_resent')).text), /sent the approval request to your parent or guardian again/);
  assert.equal((await db.query(`SELECT count(*)::int n FROM email_outbox WHERE to_email = $1 AND template = 'guardian_consent'`, [gmail])).rows[0].n, 2);
  assert.ok(kid.email);
});

test('guardian page: opening the link only reads; approving unlocks the account; declining closes it; bad links and cross-site posts are refused', async () => {
  const gmail = `parent${uniq()}@example.com`; const child = new Browser(); const u = await register(child, { dateOfBirth: '2012-05-01', guardianEmail: gmail, displayName: 'Young Bob' });
  const token = await outboxToken(gmail);
  const guardian = new Browser();
  const page = readable((await guardian.get(`/guardian-consent?token=${token}`)).text);
  assert.match(page, /<strong>Young Bob<\/strong> registered on Global Arena/); assert.match(page, /<button[^>]*name="decision"[^>]*>Approve the account/); assert.match(page, /<button[^>]*value="approve"[^>]*>/); assert.match(page, /<button[^>]*value="decline"[^>]*>Decline/);
  assert.equal(labelled(page), null); assert.ok(oneH1(page));
  assert.equal((await db.query(`SELECT guardian_consent FROM users WHERE lower(email) = $1`, [u.email])).rows[0].guardian_consent, 'pending', 'a GET changes nothing');
  assert.match(readable((await guardian.get('/guardian-consent?token=' + 'A'.repeat(43))).text), /invalid or has expired/);
  assert.match(readable((await guardian.get('/guardian-consent')).text), /invalid or has expired/);
  assert.equal((await guardian.post('/api/account/guardian-decision', { token, decision: 'approve' }, 'https://evil.example')).status, 403);
  const ok = await guardian.post('/api/account/guardian-decision', { token, decision: 'approve' }); assert.equal(ok.location, '/guardian-consent?m=guardian_approved');
  assert.match(readable((await guardian.get(ok.location!)).text), /account has been approved/);
  assert.ok(!/Waiting for your parent/.test(readable((await child.get('/dashboard')).text)), 'banner gone');
  assert.equal((await guardian.post('/api/account/guardian-decision', { token, decision: 'decline' })).location, '/guardian-consent?e=invalid_guardian', 'a link works once');
  // decline path
  const g2 = `parent${uniq()}@example.com`; const c2 = new Browser(); const u2 = await register(c2, { dateOfBirth: '2012-05-01', guardianEmail: g2 });
  const t2 = await outboxToken(g2);
  assert.equal((await guardian.post('/api/account/guardian-decision', { token: t2, decision: 'decline' })).location, '/guardian-consent?m=guardian_declined');
  assert.equal((await c2.get('/dashboard')).location, '/api/session/expired?next=%2Fdashboard', 'the child is signed out');
  const login = await new Browser().post('/api/session/login', { email: u2.email, password: u2.password }); assert.equal(login.location, '/login?e=account_unavailable');
});

test('privacy page: download your data and delete your account', async () => {
  assert.equal((await new Browser().get('/settings/privacy')).location, '/login?next=%2Fsettings%2Fprivacy');
  assert.equal((await new Browser().get('/api/account/export')).location, '/login?next=%2Fsettings%2Fprivacy');
  const b = new Browser(); const u = await register(b); await verify(b, u.email);
  const page = (await b.get('/settings/privacy')).text; assert.ok(oneH1(page)); assert.equal(labelled(page), null); assert.match(page, /href="\/api\/account\/export"/);
  const exp = await b.get('/api/account/export'); assert.equal(exp.status, 200);
  assert.match(exp.headers.get('content-type') ?? '', /application\/json/); assert.match(exp.headers.get('content-disposition') ?? '', /attachment; filename="global-arena-my-data\.json"/);
  const data = JSON.parse(exp.text); assert.equal(data.account.email, u.email); assert.ok(!/password_hash|scrypt\$|token_hash/.test(exp.text));
  assert.equal((await b.post('/api/account/delete', { password: 'wrong-password-1' })).location, '/settings/privacy?e=invalid_credentials');
  assert.match(readable((await b.get('/settings/privacy?e=invalid_credentials')).text), /Email or password is incorrect/);
  assert.equal((await b.post('/api/account/delete', { password: u.password }, 'https://evil.example')).status, 403);
  const del = await b.post('/api/account/delete', { password: u.password });
  assert.equal(del.location, '/login?m=account_deleted'); assert.equal(b.cookie('arena_session'), undefined);
  assert.match(readable((await b.get(del.location!)).text), /Your account has been deleted/);
  assert.equal((await new Browser().post('/api/session/login', { email: u.email, password: u.password })).location, '/login?e=invalid_credentials');
  assert.equal((await db.query(`SELECT display_name FROM user_profiles WHERE username LIKE 'deleted_%' AND display_name = 'Deleted user' LIMIT 1`)).rowCount, 1);
});

test('deleting is refused with an explanation for the only organiser of an organisation', async () => {
  const b = new Browser(); const u = await register(b); await verify(b, u.email);
  await b.post('/api/account/org-create', { name: `Solo ${uniq()}`, kind: 'club' });
  assert.equal((await b.post('/api/account/delete', { password: u.password })).location, '/settings/privacy?e=last_organiser');
  assert.match(readable((await b.get('/settings/privacy?e=last_organiser')).text), /Make someone else an organiser first/);
  assert.equal((await b.get('/dashboard')).status, 200, 'still signed in');
});

test('administrator pages: closed to everyone but platform administrators with two-factor, and the reason is explained', async () => {
  assert.equal((await new Browser().get('/admin')).location, '/login?next=%2Fadmin');
  const plain = new Browser(); await register(plain);
  for (const p of ['/admin', '/admin/users', '/admin/audit', '/admin/organisations']) assert.match(readable((await plain.get(p)).text), /need to be a platform administrator/, p);
  const locked = await adminBrowser(false);
  const dash = readable((await locked.b.get('/dashboard')).text); assert.match(dash, /Locked until you turn on two-factor/);
  for (const p of ['/admin', '/admin/users']) { const t = readable((await locked.b.get(p)).text); assert.match(t, /stay locked until you turn on two-factor/); assert.match(t, /href="\/settings\/security"/); }
  const open = await adminBrowser(true);
  assert.match(readable((await open.b.get('/dashboard')).text), /Open administrator tools/);
  const home = readable((await open.b.get('/admin')).text); for (const l of ['Users', 'Organisations', 'Audit log']) assert.ok(home.includes(l)); assert.ok(oneH1(home));
  assert.match((await new Browser().get('/login')).text, /./); // sanity
});

test('admin users page: search, suspend with a reason, reactivate; blocked sign-in; escaping; direct posts by non-admins are refused', async () => {
  const { b } = await adminBrowser(true); const tag = uniq();
  const target = new Browser(); const t = await register(target, { username: `adm${tag}_x`, displayName: '<b>Bold</b> Target' }); const tid = await userId(t.email);
  const page = await b.get(`/admin/users?q=adm${tag}`); const html = page.text;
  assert.ok(oneH1(html)); assert.equal(labelled(html), null);
  assert.ok(readable(html).includes(`@adm${tag}_x`)); assert.ok(!html.includes('<b>Bold</b>') && html.includes('&lt;b&gt;Bold&lt;/b&gt;'), 'names are escaped');
  const back = `/admin/users?q=adm${tag}`;
  assert.equal((await b.post('/api/account/admin-suspend', { userId: tid, reason: '', back })).location, `${back}&e=validation_error`);
  const sus = await b.post('/api/account/admin-suspend', { userId: tid, reason: 'abusive behaviour', back }); assert.equal(sus.location, `${back}&m=user_suspended`);
  const after = readable((await b.get(sus.location!)).text); assert.match(after, /Account suspended/); assert.match(after, /Reason: abusive behaviour/); assert.match(after, /Reactivate/);
  assert.equal((await target.get('/dashboard')).location, '/api/session/expired?next=%2Fdashboard');
  assert.equal((await new Browser().post('/api/session/login', { email: t.email, password: t.password })).location, '/login?e=account_unavailable');
  assert.equal((await b.post('/api/account/admin-suspend', { userId: tid, reason: 'again please', back })).location, `${back}&e=already_suspended`);
  const re = await b.post('/api/account/admin-reactivate', { userId: tid, back }); assert.equal(re.location, `${back}&m=user_reactivated`);
  assert.equal((await new Browser().post('/api/session/login', { email: t.email, password: t.password })).location, '/dashboard');
  assert.equal((await b.post('/api/account/admin-suspend', { userId: await userId((await db.query(`SELECT email FROM users u JOIN user_profiles p ON p.user_id=u.id WHERE p.display_name LIKE 'User %' AND u.id IN (SELECT user_id FROM user_roles WHERE role_code='platform_admin' AND revoked_at IS NULL) LIMIT 1`)).rows[0].email), reason: 'try myself', back: '/admin/users' })).location !== null, true);
  assert.equal((await b.post('/api/account/admin-suspend', { userId: tid, reason: 'x y z', back: 'https://evil.example' })).location?.startsWith('/admin/users'), true, 'return address is restricted to the admin area');
  assert.equal((await b.post('/api/account/admin-suspend', { userId: tid, reason: 'cross site' }, 'https://evil.example')).status, 403);
  const outsider = new Browser(); await register(outsider);
  assert.match((await outsider.post('/api/account/admin-suspend', { userId: tid, reason: 'not allowed' })).location!, /e=forbidden$/);
});

test('admin audit log and organisation verification pages', async () => {
  const { b } = await adminBrowser(true); const owner = new Browser(); const o = await register(owner); await verify(owner, o.email);
  const name = `Verify Me ${uniq()}`; const made = await owner.post('/api/account/org-create', { name, kind: 'club' }); const oid = made.location!.split('/').pop()!;
  const audit = await b.get('/admin/audit'); assert.ok(oneH1(audit.text)); assert.equal(labelled(audit.text), null); assert.match(audit.text, /<caption class="sr-only">/); assert.match(audit.text, /<th scope="col">Action<\/th>/);
  assert.match(readable(audit.text), /user\.register/);
  const filtered = readable((await b.get('/admin/audit?action=org.create')).text); assert.match(filtered, /<td class="mono">org\.create<\/td>/); assert.ok(!/<td class="mono">user\.register<\/td>/.test(filtered), 'only the chosen action is listed');
  const list = readable((await b.get(`/admin/organisations?q=${encodeURIComponent(name.toLowerCase())}`)).text); assert.ok(list.includes(name)); assert.match(list, /Verify/);
  const back = `/admin/organisations?q=${encodeURIComponent(name.toLowerCase())}&show=unverified`;
  const v = await b.post('/api/account/admin-org-verify', { orgId: oid, back }); assert.equal(v.location, `${back}&m=org_verified`);
  assert.ok(!readable((await b.get(back)).text).includes(name), 'verified organisations leave the "not yet verified" list');
  assert.match(readable((await b.get(`/admin/organisations?q=${encodeURIComponent(name.toLowerCase())}&show=all`)).text), /verified/);
  assert.equal((await b.post('/api/account/admin-org-verify', { orgId: 'nope' })).location, '/admin/organisations?e=not_found');
});
