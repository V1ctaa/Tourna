import { Inject, Injectable } from '@nestjs/common';
import { can } from '../../../packages/shared-types/src/index.ts';
import type { Actor } from '../../../packages/shared-types/src/index.ts';
import { CONFIG, DB } from './config.ts';
import type { ApiConfig } from './config.ts';
import type { Pool } from './db.ts';
import { audit } from './audit.ts';
import { ApiError } from './validation.ts';
import type { CreateOrgDto } from './validation.ts';

const orgDto = (o: any) => ({ id: o.id, name: o.name, kind: o.kind, countryCode: o.country_code, verified: o.verified, createdAt: o.created_at });

@Injectable()
export class OrganisationsService {
  constructor(@Inject(DB) private pool: Pool, @Inject(CONFIG) private cfg: ApiConfig) {}

  private async orgOr404(id: string) {
    const o = (await this.pool.query('SELECT * FROM organisations WHERE id = $1', [id])).rows[0];
    if (!o) throw new ApiError(404, 'not_found', 'Organisation not found.');
    return o;
  }
  private manages(actor: Actor, orgId: string) { return can(actor, 'user.manage') || can(actor, 'org.members.manage', { organisationId: orgId }); }

  async create(actor: Actor, dto: CreateOrgDto) {
    const u = (await this.pool.query('SELECT email_verified_at, guardian_consent FROM users WHERE id = $1', [actor.userId])).rows[0];
    if (!u.email_verified_at) throw new ApiError(403, 'email_not_verified', 'Verify your email address before creating an organisation.');
    if (['pending', 'denied'].includes(u.guardian_consent)) throw new ApiError(403, 'guardian_consent_required', 'This account needs guardian consent before it can create an organisation.');
    const recent = (await this.pool.query(`SELECT count(*)::int n FROM organisations WHERE created_by = $1 AND created_at > now() - interval '24 hours'`, [actor.userId])).rows[0].n;
    if (recent >= this.cfg.orgCreateMaxPerDay) { const e = new ApiError(429, 'too_many_attempts', 'Organisation creation limit reached. Try again later.'); (e as ApiError & { retryAfterSec?: number }).retryAfterSec = 3600; throw e; }
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const o = (await c.query(`INSERT INTO organisations(name, kind, country_code, created_by) VALUES ($1,$2,$3,$4) RETURNING *`, [dto.name, dto.kind, dto.countryCode ?? null, actor.userId])).rows[0];
      await c.query('INSERT INTO organisation_members(organisation_id, user_id) VALUES ($1,$2)', [o.id, actor.userId]);
      await c.query(`INSERT INTO user_roles(user_id, role_code, scope_id, granted_by) VALUES ($1,'organiser',$2,$1)`, [actor.userId, o.id]);
      await audit(c, { actorId: actor.userId, action: 'org.create', entityType: 'organisation', entityId: o.id, details: { kind: dto.kind } });
      await c.query('COMMIT');
      return orgDto(o);
    } catch (e: any) {
      await c.query('ROLLBACK').catch(() => {});
      if (e?.code === '23505') throw new ApiError(409, 'organisation_name_taken', 'An organisation with that name already exists.');
      throw e;
    } finally { c.release(); }
  }

  async get(id: string) {
    const o = await this.orgOr404(id);
    const n = (await this.pool.query('SELECT count(*)::int n FROM organisation_members WHERE organisation_id = $1 AND left_at IS NULL', [id])).rows[0].n;
    return { ...orgDto(o), memberCount: n };
  }

  async mine(userId: string) {
    const { rows } = await this.pool.query(
      `SELECT o.*, m.joined_at,
              COALESCE((SELECT json_agg(r.role_code ORDER BY r.role_code) FROM user_roles r WHERE r.user_id = m.user_id AND r.scope_id = o.id AND r.revoked_at IS NULL), '[]') AS roles
       FROM organisation_members m JOIN organisations o ON o.id = m.organisation_id
       WHERE m.user_id = $1 AND m.left_at IS NULL ORDER BY o.name`, [userId]);
    return { items: rows.map((r) => ({ ...orgDto(r), joinedAt: r.joined_at, roles: r.roles })) };
  }

  async verify(actor: Actor, id: string) {
    if (!can(actor, 'user.manage')) throw new ApiError(403, 'forbidden', 'Only platform administrators can verify organisations.');
    await this.orgOr404(id);
    await this.pool.query('UPDATE organisations SET verified = true WHERE id = $1', [id]);
    await audit(this.pool, { actorId: actor.userId, action: 'org.verify', entityType: 'organisation', entityId: id });
    return this.get(id);
  }

  /** Keyset pagination ordered by user id: stable while members join and leave. */
  async listMembers(actor: Actor, id: string, limit: number, cursor: string | null) {
    await this.orgOr404(id);
    if (!this.manages(actor, id)) throw new ApiError(403, 'forbidden', 'You may not list this organisation\'s members.');
    const { rows } = await this.pool.query(
      `SELECT m.user_id, m.joined_at, p.username, p.display_name FROM organisation_members m JOIN user_profiles p ON p.user_id = m.user_id
       WHERE m.organisation_id = $1 AND m.left_at IS NULL AND ($2::uuid IS NULL OR m.user_id > $2::uuid) ORDER BY m.user_id LIMIT $3`, [id, cursor, limit + 1]);
    const page = rows.slice(0, limit);
    const roles = page.length ? (await this.pool.query(
      `SELECT user_id, id, role_code FROM user_roles WHERE scope_id = $1 AND revoked_at IS NULL AND user_id = ANY($2::uuid[])`, [id, page.map((r) => r.user_id)])).rows : [];
    return {
      items: page.map((r) => ({ userId: r.user_id, username: r.username, displayName: r.display_name, joinedAt: r.joined_at,
        roles: roles.filter((x) => x.user_id === r.user_id).map((x) => ({ id: x.id, role: x.role_code })) })),
      nextCursor: rows.length > limit ? page[page.length - 1].user_id : null,
    };
  }

  async addMember(actor: Actor, id: string, who: { userId?: string; username?: string }) {
    await this.orgOr404(id);
    if (!this.manages(actor, id)) throw new ApiError(403, 'forbidden', 'You may not add members to this organisation.');
    // Only people who may manage this organisation can look users up by name (so usernames cannot be probed by everyone).
    let userId = who.userId;
    if (!userId) {
      const f = await this.pool.query('SELECT user_id FROM user_profiles WHERE lower(username) = lower($1)', [who.username]);
      if (!f.rowCount) throw new ApiError(404, 'not_found', 'User not found.');
      userId = f.rows[0].user_id as string;
    }
    const t = (await this.pool.query('SELECT status FROM users WHERE id = $1', [userId])).rows[0];
    if (!t || t.status === 'deleted') throw new ApiError(404, 'not_found', 'User not found.');
    if (t.status !== 'active') throw new ApiError(409, 'user_not_active', 'Only active users can be added.');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const ex = (await c.query('SELECT left_at FROM organisation_members WHERE organisation_id = $1 AND user_id = $2 FOR UPDATE', [id, userId])).rows[0];
      if (ex && ex.left_at === null) { await c.query('ROLLBACK'); throw new ApiError(409, 'already_member', 'That user is already a member.'); }
      if (ex) await c.query('UPDATE organisation_members SET left_at = NULL, joined_at = now() WHERE organisation_id = $1 AND user_id = $2', [id, userId]);
      else await c.query('INSERT INTO organisation_members(organisation_id, user_id) VALUES ($1,$2)', [id, userId]);
      await audit(c, { actorId: actor.userId, action: 'org.member_add', entityType: 'organisation', entityId: id, details: { userId, rejoin: !!ex } });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    return { userId, organisationId: id };
  }

  async removeMember(actor: Actor, id: string, userId: string) {
    await this.orgOr404(id);
    const self = actor.userId === userId;
    if (!self && !this.manages(actor, id)) throw new ApiError(403, 'forbidden', 'You may not remove members from this organisation.');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const m = (await c.query('SELECT 1 FROM organisation_members WHERE organisation_id = $1 AND user_id = $2 AND left_at IS NULL FOR UPDATE', [id, userId])).rows[0];
      if (!m) { await c.query('ROLLBACK'); throw new ApiError(404, 'not_found', 'Member not found.'); }
      // An organisation must always keep at least one organiser.
      const orgs = (await c.query(`SELECT user_id FROM user_roles WHERE scope_id = $1 AND role_code = 'organiser' AND revoked_at IS NULL FOR UPDATE`, [id])).rows;
      if (orgs.length === 1 && orgs[0].user_id === userId) { await c.query('ROLLBACK'); throw new ApiError(409, 'last_organiser', 'An organisation must keep at least one organiser. Grant the role to someone else first.'); }
      const revoked = (await c.query(`SELECT count(*)::int n FROM user_roles WHERE user_id = $1 AND scope_id = $2 AND revoked_at IS NULL`, [userId, id])).rows[0].n;
      await c.query('UPDATE organisation_members SET left_at = now() WHERE organisation_id = $1 AND user_id = $2', [id, userId]);   // trigger revokes their roles
      await audit(c, { actorId: actor.userId, action: self ? 'org.member_leave' : 'org.member_remove', entityType: 'organisation', entityId: id, details: { userId, rolesRevoked: revoked } });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
}
