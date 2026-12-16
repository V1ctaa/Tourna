// Shared helpers for the end-to-end web tests: a tiny cookie-keeping client that does not follow redirects (so every redirect and cookie
// can be asserted), plus account helpers. No browser is available in the build environment.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

export const WEB = process.env.WEB_URL!; export const API = process.env.API_URL!;
export const db = new pg.Pool();
export const closeDb = async () => { await db.end(); };
export const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
let ipN = 1 + (process.pid % 200) * 250;   // each test file gets its own address range

export interface Res { status: number; headers: Headers; text: string; location: string | null; setCookies: string[] }
/** A tiny cookie-keeping client that does not follow redirects, so every redirect and cookie can be asserted. */
export class Browser {
  jar = new Map<string, string>();
  ip = `10.9.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;
  cookie(name: string) { return this.jar.get(name); }
  async req(method: string, path: string, o: { form?: Record<string, string>; origin?: string | null } = {}): Promise<Res> {
    const headers: Record<string, string> = { 'x-forwarded-for': this.ip };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (method !== 'GET') { const origin = o.origin === undefined ? WEB : o.origin; if (origin !== null) headers.origin = origin; }
    let body: string | undefined;
    if (o.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(o.form).toString(); }
    const res = await fetch(WEB + path, { method, headers, body, redirect: 'manual' });
    const setCookies = res.headers.getSetCookie();
    for (const c of setCookies) {
      const [pair, ...attrs] = c.split(';').map((s) => s.trim());
      const eq = pair.indexOf('='); const name = pair.slice(0, eq), value = pair.slice(eq + 1);
      const maxAge = attrs.find((a) => /^max-age=/i.test(a)); const exp = attrs.find((a) => /^expires=/i.test(a));
      const dead = (maxAge && Number(maxAge.split('=')[1]) <= 0) || (exp && new Date(exp.slice(8)).getTime() < Date.now()) || value === '';
      if (dead) this.jar.delete(name); else this.jar.set(name, value);
    }
    const loc = res.headers.get('location');
    return { status: res.status, headers: res.headers, text: await res.text(), location: loc ? new URL(loc, WEB).pathname + new URL(loc, WEB).search : null, setCookies };
  }
  get(path: string) { return this.req('GET', path); }
  post(path: string, form: Record<string, string> = {}, origin?: string | null) { return this.req('POST', path, { form, origin }); }
  /** GET, following redirects (max 5), returning the final response. */
  async browse(path: string): Promise<Res> { let r = await this.get(path); for (let i = 0; i < 5 && r.location; i++) r = await this.get(r.location); return r; }
}

export const newUser = (over: Record<string, string> = {}) => { const u = uniq(); return { email: `u${u}@example.com`, password: 'correct-horse-battery', username: `user_${u}`, displayName: `User ${u}`, ...over }; };
export async function register(b: Browser, over: Record<string, string> = {}) {
  const u = newUser(over);
  const r = await b.post('/api/session/register', u);
  assert.equal(r.status, 303, r.text); assert.equal(r.location, '/dashboard?m=registered', `registration failed: ${r.location}`);
  return { ...u, res: r };
}
/** React inserts <!-- --> between adjacent text nodes; remove them so text can be matched as a person would read it. */
export const readable = (html: string) => html.replace(/<!-- -->/g, '');
export const outboxToken = async (email: string) => (await db.query(`SELECT payload->>'token' AS t FROM email_outbox WHERE to_email = $1 ORDER BY id DESC LIMIT 1`, [email])).rows[0].t as string;
export async function verify(b: Browser, email: string) {
  const r = await b.post('/api/account/verify-email', { token: await outboxToken(email) });
  assert.equal(r.location, '/dashboard?m=verified', r.location ?? r.text);
}
export const nowCounter = () => Math.floor(Date.now() / 30000);
export const inputs = (html: string) => [...html.matchAll(/<input\b[^>]*>/g)].map((m) => m[0]).filter((t) => !/type="hidden"/.test(t));

