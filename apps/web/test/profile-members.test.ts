// End-to-end tests for the profile page and organisation member management (over HTTP; see helpers.ts for what that does and does not cover).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Browser, closeDb, db, inputs, newUser, readable, register, uniq, verify } from './helpers.ts';

after(closeDb);

/** A verified organiser who has created an organisation; returns the browser, the user and the organisation id. */
async function organiser() {
  const b = new Browser(); const u = await register(b); await verify(b, u.email);
  const made = await b.post('/api/account/org-create', { name: `Club ${uniq()}`, kind: 'club' });
  return { b, u, orgId: made.location!.split('/').pop()! };
}

test('profile page: needs sign-in; shows current values; saving updates them everywhere; fields are labelled', async () => {
  assert.equal((await new Browser().get('/settings/profile')).location, '/login?next=%2Fsettings%2Fprofile');
  const b = new Browser(); const u = await register(b);
  const page = await b.get('/settings/profile');
  assert.equal(page.status, 200); assert.equal((page.text.match(/<h1\b/g) ?? []).length, 1);
  for (const tag of inputs(page.text)) { const id = /\bid="([^"]+)"/.exec(tag)![1]; assert.match(page.text, new RegExp(`<label[^>]*for="${id}"`), `label for ${id}`); }
  assert.match(page.text, /<label[^>]*for="bio"/); assert.match(page.text, /<label[^>]*for="visibility"/);
  assert.ok(page.text.includes(`value="${u.displayName}"`), 'current display name is pre-filled');
  const newName = `renamed_${uniq()}`;
  const save = await b.post('/api/account/profile', { displayName: 'Ann Okello', username: newName, bio: 'Chess and football.', city: 'Kampala', countryCode: 'ug', visibility: 'public' });
  assert.equal(save.location, '/settings/profile?m=profile_saved');
  const after = readable((await b.get('/settings/profile?m=profile_saved')).text);
  assert.match(after, /Your profile has been saved/); assert.ok(after.includes('value="Ann Okello"')); assert.ok(after.includes(`value="${newName}"`)); assert.ok(after.includes('value="Kampala"')); assert.ok(after.includes('value="UG"'));
  assert.match(after, /<option value="public" selected/);
  const dash = readable((await b.get('/dashboard')).text);
  assert.match(dash, /Welcome, Ann Okello/); assert.match(dash, /public/);
  const row = (await db.query('SELECT username FROM username_history uh JOIN users u ON u.id = uh.user_id WHERE lower(u.email) = $1', [u.email])).rows;
  assert.deepEqual(row.map((r) => r.username), [u.username], 'the old username is kept on record');
});

test('profile page: errors are explained from a fixed list; markup in the bio is escaped; cross-site posts are refused', async () => {
  const taken = new Browser(); const t = await register(taken);
  const b = new Browser(); await register(b);
  const base = { displayName: 'Valid Name', username: `ok_${uniq()}`, bio: '', city: '', countryCode: '', visibility: 'private' };
  assert.equal((await b.post('/api/account/profile', { ...base, username: t.username })).location, '/settings/profile?e=username_taken');
  assert.match((await b.get('/settings/profile?e=username_taken')).text, /already taken/);
  assert.equal((await b.post('/api/account/profile', { ...base, username: 'x' })).location, '/settings/profile?e=validation_error');
  assert.equal((await b.post('/api/account/profile', { ...base, visibility: 'everyone' })).location, '/settings/profile?e=validation_error');
  const evil = '</textarea><script>alert(1)</script>';
  assert.equal((await b.post('/api/account/profile', { ...base, bio: evil })).location, '/settings/profile?m=profile_saved');
  const page = (await b.get('/settings/profile')).text;
  assert.ok(!page.includes(evil) && !page.includes('<script>alert(1)'), 'the stored bio cannot break out of the textarea');
  assert.match(page, /&lt;\/textarea&gt;&lt;script&gt;/);
  assert.equal((await b.post('/api/account/profile', base, 'https://evil.example')).status, 403);
  assert.equal((await new Browser().post('/api/account/profile', base)).location, '/login', 'signed-out posts go to sign-in');
});

test('members page: only organisers of that organisation can use it; others get a plain explanation, not data', async () => {
  const { b, orgId } = await organiser();
  const page = await b.get(`/organisations/${orgId}/members`);
  assert.equal(page.status, 200); assert.match(page.text, /Add a member/); assert.equal((page.text.match(/<h1\b/g) ?? []).length, 1);
  const other = new Browser(); await register(other);
  const denied = await other.get(`/organisations/${orgId}/members`);
  assert.match(denied.text, /Only organisers of this organisation can manage its members/); assert.ok(!/Add a member/.test(denied.text));
  assert.equal((await new Browser().get(`/organisations/${orgId}/members`)).location, `/login?next=${encodeURIComponent(`/organisations/${orgId}/members`)}`);
  assert.equal((await b.get('/organisations/not-a-uuid/members')).status, 404);
  assert.equal((await b.get(`/organisations/${randomUUID()}/members`)).status, 404);
});

test('the "Manage members" link appears only for organisers of that organisation', async () => {
  const { b, orgId } = await organiser();
  assert.match((await b.get(`/organisations/${orgId}`)).text, /Manage members/);
  const other = new Browser(); await register(other);
  assert.ok(!/Manage members/.test((await other.get(`/organisations/${orgId}`)).text));
  assert.ok(!/Manage members/.test((await new Browser().get(`/organisations/${orgId}`)).text));
});

test('managing members end to end: add by username, give and remove a role, remove the member; errors are explained', async () => {
  const { b, orgId } = await organiser();
  const guest = new Browser(); const g = await register(guest);
  const back = `/organisations/${orgId}/members`;
  assert.equal((await b.post('/api/account/member-add', { orgId, username: g.username })).location, `${back}?m=member_added`);
  let page = readable((await b.get(`${back}?m=member_added`)).text);
  assert.match(page, /Member added/); assert.ok(page.includes(g.displayName)); assert.ok(page.includes(`@${g.username}`));
  assert.equal((await b.post('/api/account/member-add', { orgId, username: g.username })).location, `${back}?e=already_member`);
  assert.match((await b.get(`${back}?e=already_member`)).text, /already a member/);
  assert.equal((await b.post('/api/account/member-add', { orgId, username: `nobody_${uniq()}` })).location, `${back}?e=not_found`);
  assert.match((await b.get(`${back}?e=not_found`)).text, /was not found/);
  assert.equal((await b.post('/api/account/member-add', { orgId, username: 'x' })).location, `${back}?e=validation_error`);

  const guestId = (await db.query('SELECT user_id FROM user_profiles WHERE username = $1', [g.username])).rows[0].user_id as string;
  assert.equal((await b.post('/api/account/role-grant', { orgId, userId: guestId, role: 'official' })).location, `${back}?m=role_granted`);
  assert.equal((await b.post('/api/account/role-grant', { orgId, userId: guestId, role: 'official' })).location, `${back}?e=role_already_granted`);
  assert.equal((await b.post('/api/account/role-grant', { orgId, userId: guestId, role: 'platform_admin' })).location, '/organisations?e=not_found', 'platform roles cannot be granted from this screen');
  page = readable((await b.get(back)).text);
  assert.match(page, /<span class="pill">official<\/span>/);
  assert.match((await guest.get('/dashboard')).text.replace(/<!-- -->/g, ''), /official<\/span>|official \(organisation\)/, 'the member sees the new role');
  const assignment = (await db.query(`SELECT id FROM user_roles WHERE user_id = $1 AND role_code = 'official' AND revoked_at IS NULL`, [guestId])).rows[0].id as string;
  assert.equal((await b.post('/api/account/role-revoke', { orgId, userId: guestId, assignmentId: assignment })).location, `${back}?m=role_revoked`);
  assert.ok(!/<span class="pill">official<\/span>/.test(readable((await b.get(back)).text)));

  assert.equal((await b.post('/api/account/member-remove', { orgId, userId: guestId })).location, `${back}?m=member_removed`);
  assert.ok(!readable((await b.get(back)).text).includes(`@${g.username}`));
  assert.equal((await b.post('/api/account/member-remove', { orgId, userId: guestId })).location, `${back}?e=not_found`);
});

test('the last organiser cannot be removed from the members screen, and the reason is shown', async () => {
  const { b, u, orgId } = await organiser();
  const me = (await db.query('SELECT user_id FROM user_profiles WHERE username = $1', [u.username])).rows[0].user_id as string;
  const back = `/organisations/${orgId}/members`;
  assert.equal((await b.post('/api/account/member-remove', { orgId, userId: me })).location, `${back}?e=last_organiser`);
  assert.match((await b.get(`${back}?e=last_organiser`)).text, /must keep at least one organiser/);
});

test('ordinary members cannot use the management actions even by posting directly', async () => {
  const { orgId } = await organiser();
  const outsider = new Browser(); const o = await register(outsider);
  const target = new Browser(); const t = await register(target);
  const tid = (await db.query('SELECT user_id FROM user_profiles WHERE username = $1', [t.username])).rows[0].user_id as string;
  const back = `/organisations/${orgId}/members`;
  assert.equal((await outsider.post('/api/account/member-add', { orgId, username: t.username })).location, `${back}?e=forbidden`);
  assert.equal((await outsider.post('/api/account/role-grant', { orgId, userId: tid, role: 'organiser' })).location, `${back}?e=forbidden`);
  assert.equal((await outsider.post('/api/account/member-remove', { orgId, userId: tid })).location, `${back}?e=forbidden`);
  assert.equal((await outsider.post('/api/account/member-add', { orgId, username: t.username }, 'https://evil.example')).status, 403, 'cross-site refused');
  assert.equal((await db.query('SELECT count(*)::int n FROM organisation_members WHERE user_id = $1', [tid])).rows[0].n, 0, 'nothing changed');
  void o;
});

test('member list paging: the next-page link carries the cursor and the page size; every member appears exactly once', async () => {
  const { b, orgId } = await organiser();
  const names: string[] = [];
  for (let i = 0; i < 4; i++) { const g = new Browser(); const u = await register(g, { displayName: `Pager ${i} ${uniq()}` }); names.push(u.username); await b.post('/api/account/member-add', { orgId, username: u.username }); }
  const seen: string[] = []; let path: string | null = `/organisations/${orgId}/members?limit=2`; let pages = 0;
  while (path && pages < 6) {
    const html = readable((await b.get(path)).text); pages++;
    seen.push(...[...html.matchAll(/class="mono">@([A-Za-z0-9_]+)</g)].map((m) => m[1]));
    const next = /<a[^>]*href="([^"]+)"[^>]*rel="next"|<a[^>]*rel="next"[^>]*href="([^"]+)"/.exec(html);
    path = next ? (next[1] ?? next[2]).replace(/&amp;/g, '&') : null;
  }
  assert.equal(pages, 3, '5 members at 2 per page = 3 pages'); assert.equal(seen.length, 5); assert.equal(new Set(seen).size, 5);
  for (const n of names) assert.ok(seen.includes(n), `${n} is listed`);
  assert.ok(!/Next page/.test((await b.get(`/organisations/${orgId}/members?limit=100`)).text), 'no next link when everything fits');
});

test('navigation shows the Profile link to signed-in people only', async () => {
  const b = new Browser();
  assert.ok(!/href="\/settings\/profile"/.test((await b.get('/login')).text));
  await register(b);
  assert.match((await b.get('/dashboard')).text, /href="\/settings\/profile"/);
  void newUser;
});
