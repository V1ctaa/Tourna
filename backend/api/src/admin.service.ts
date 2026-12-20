import { Inject, Injectable } from '@nestjs/common';
import { can } from '../../../packages/shared-types/src/index.ts';
import type { Actor } from '../../../packages/shared-types/src/index.ts';
import { DB } from './config.ts';
import type { Pool } from './db.ts';
import { audit } from './audit.ts';
import { ApiError } from './validation.ts';

/** Platform administrator tools. Every method needs the platform_admin role AND confirmed two-factor authentication. */
@Injectable()
export class AdminService {
  constructor(@Inject(DB) private pool: Pool) {}

  private assertAdmin(actor: Actor) {
    if (can(actor, 'user.manage')) return;
    if (actor.roles.some((r) => r.role === 'platform_admin') && !actor.mfa) throw new ApiError(403, 'mfa_required', 'Turn on two-factor authentication to use administrator tools.');
    throw new ApiError(403, 'forbidden', 'Administrator access is required.');
  }

  async listUsers(actor: Actor, f: { q: string | null; status: string | null; limit: number; cursor: string | null }) {
    this.assertAdmin(actor);
    const like = f.q ? `${f.q.replace(/[\\%_]/g, '\\$&').toLowerCase()}%` : null;
    const { rows } = await this.pool.query(
      `SELECT u.id, u.email, u.status, u.suspended_reason, u.email_verified_at, u.mfa_enabled, u.guardian_consent, u.created_at, p.username, p.display_name,
              COALESCE((SELECT json_agg(r.role_code) FROM user_roles r WHERE r.user_id = u.id AND r.scope_id IS NULL AND r.revoked_at IS NULL), '[]') AS roles
       FROM users u JOIN user_profiles p ON p.user_id = u.id
       WHERE ($1::text IS NULL OR lower(p.username) LIKE $1 OR lower(u.email) LIKE $1 OR lower(p.display_name) LIKE $1)
         AND ($2::text IS NULL OR u.status = $2) AND ($3::uuid IS NULL OR u.id > $3::uuid)
       ORDER BY u.id LIMIT $4`, [like, f.status, f.cursor, f.limit + 1]);
    const page = rows.slice(0, f.limit);
    return {
      items: page.map((r) => ({ id: r.id, username: r.username, displayName: r.display_name, email: r.email, status: r.status, suspendedReason: r.suspended_reason,
        emailVerified: r.email_verified_at !== null, mfaEnabled: r.mfa_enabled, guardianConsent: r.guardian_consent, roles: r.roles, createdAt: r.created_at })),
      nextCursor: rows.length > f.limit ? page[page.length - 1].id : null,
    };
  }

  async suspend(actor: Actor, targetId: string, reason: string) {
    this.assertAdmin(actor);
    if (targetId === actor.userId) throw new ApiError(409, 'cannot_suspend_self', 'You cannot suspend your own account.');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const t = (await c.query('SELECT status FROM users WHERE id = $1 FOR UPDATE', [targetId])).rows[0];
      if (!t || t.status === 'deleted') throw new ApiError(404, 'not_found', 'User not found.');
      if (t.status === 'suspended') throw new ApiError(409, 'already_suspended', 'That account is already suspended.');
      const isAdmin = (await c.query(`SELECT 1 FROM user_roles WHERE user_id = $1 AND role_code = 'platform_admin' AND revoked_at IS NULL`, [targetId])).rowCount;
      if (isAdmin) {
        const others = (await c.query(`SELECT count(*)::int n FROM user_roles r JOIN users x ON x.id = r.user_id WHERE r.role_code = 'platform_admin' AND r.revoked_at IS NULL AND x.status = 'active' AND r.user_id <> $1`, [targetId])).rows[0].n;
        if (others === 0) throw new ApiError(409, 'last_admin', 'That is the only active platform administrator.');
      }
      await c.query(`UPDATE users SET status = 'suspended', suspended_reason = $2, updated_at = now() WHERE id = $1`, [targetId, reason]);
      await c.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [targetId]);
      await audit(c, { actorId: actor.userId, action: 'admin.suspend', entityType: 'user', entityId: targetId, details: { reason } });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async reactivate(actor: Actor, targetId: string) {
    this.assertAdmin(actor);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const t = (await c.query('SELECT status, guardian_consent FROM users WHERE id = $1 FOR UPDATE', [targetId])).rows[0];
      if (!t || t.status === 'deleted') throw new ApiError(404, 'not_found', 'User not found.');
      if (t.status !== 'suspended') throw new ApiError(409, 'not_suspended', 'That account is not suspended.');
      if (t.guardian_consent === 'denied') throw new ApiError(409, 'guardian_declined', 'A guardian declined consent for this account; it cannot be reactivated here.');
      await c.query(`UPDATE users SET status = 'active', updated_at = now() WHERE id = $1`, [targetId]);
      await audit(c, { actorId: actor.userId, action: 'admin.reactivate', entityType: 'user', entityId: targetId });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async auditLog(actor: Actor, f: { limit: number; before: number | null; action: string | null }) {
    this.assertAdmin(actor);
    const { rows } = await this.pool.query(
      `SELECT seq, occurred_at, actor_id, action, entity_type, entity_id FROM audit_events
       WHERE ($1::bigint IS NULL OR seq < $1) AND ($2::text IS NULL OR action = $2) ORDER BY seq DESC LIMIT $3`, [f.before, f.action, f.limit + 1]);
    const page = rows.slice(0, f.limit);
    return { items: page.map((r) => ({ seq: Number(r.seq), at: r.occurred_at, actorId: r.actor_id, action: r.action, entityType: r.entity_type, entityId: r.entity_id })),
      nextBefore: rows.length > f.limit ? Number(page[page.length - 1].seq) : null };
  }

  async listOrganisations(actor: Actor, f: { q: string | null; verified: boolean | null; limit: number; cursor: string | null }) {
    this.assertAdmin(actor);
    const like = f.q ? `${f.q.replace(/[\\%_]/g, '\\$&').toLowerCase()}%` : null;
    const { rows } = await this.pool.query(
      `SELECT o.id, o.name, o.kind, o.country_code, o.verified, o.created_at, (SELECT count(*)::int FROM organisation_members m WHERE m.organisation_id = o.id AND m.left_at IS NULL) AS members
       FROM organisations o WHERE ($1::boolean IS NULL OR o.verified = $1) AND ($2::text IS NULL OR lower(o.name) LIKE $2) AND ($3::uuid IS NULL OR o.id > $3::uuid) ORDER BY o.id LIMIT $4`, [f.verified, like, f.cursor, f.limit + 1]);
    const page = rows.slice(0, f.limit);
    return { items: page.map((o) => ({ id: o.id, name: o.name, kind: o.kind, countryCode: o.country_code, verified: o.verified, memberCount: o.members, createdAt: o.created_at })), nextCursor: rows.length > f.limit ? page[page.length - 1].id : null };
  }
}
