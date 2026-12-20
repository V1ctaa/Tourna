import { Inject, Injectable } from '@nestjs/common';
import { can, roleMatrix, validateAssignment } from '../../../packages/shared-types/src/index.ts';
import type { Actor, RoleCode } from '../../../packages/shared-types/src/index.ts';
import { DB } from './config.ts';
import type { Pool } from './db.ts';
import { audit } from './audit.ts';
import { ApiError } from './validation.ts';
import type { GrantRoleDto, PatchMeDto } from './validation.ts';

const ROLES_FOR_UNCONSENTED_MINORS = ['player', 'spectator'];

@Injectable()
export class UsersService {
  constructor(@Inject(DB) private pool: Pool) {}

  private async roles(userId: string) {
    const { rows } = await this.pool.query(
      `SELECT id, role_code, scope_id, granted_at FROM user_roles WHERE user_id = $1 AND revoked_at IS NULL ORDER BY granted_at`, [userId]);
    return rows.map((r) => ({ id: r.id, role: r.role_code, scopeId: r.scope_id, grantedAt: r.granted_at }));
  }

  private async profileRow(userId: string) {
    const { rows } = await this.pool.query(
      `SELECT u.id, u.email, u.status, u.email_verified_at, u.mfa_enabled, u.guardian_consent, u.created_at,
              p.username, p.display_name, p.country_code, p.city, p.bio, p.avatar_url, p.visibility
       FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = $1`, [userId]);
    return rows[0];
  }

  async me(userId: string) {
    const p = await this.profileRow(userId);
    return {
      id: p.id, email: p.email, status: p.status, emailVerified: p.email_verified_at !== null, mfaEnabled: p.mfa_enabled,
      guardianConsent: p.guardian_consent, createdAt: p.created_at,
      profile: { username: p.username, displayName: p.display_name, countryCode: p.country_code, city: p.city, bio: p.bio, avatarUrl: p.avatar_url, visibility: p.visibility },
      roles: await this.roles(userId),
    };
  }

  async patchMe(userId: string, dto: PatchMeDto) {
    if (dto.visibility && dto.visibility !== 'private') {
      const g = (await this.pool.query('SELECT guardian_consent FROM users WHERE id = $1', [userId])).rows[0]?.guardian_consent;
      if (g === 'pending' || g === 'denied') throw new ApiError(403, 'guardian_consent_required', 'Your profile stays private until a parent or guardian approves your account.');
    }
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const cur = (await c.query('SELECT username FROM user_profiles WHERE user_id = $1 FOR UPDATE', [userId])).rows[0];
      const sets: string[] = []; const vals: unknown[] = [];
      const map: Record<string, string> = { displayName: 'display_name', bio: 'bio', city: 'city', countryCode: 'country_code', visibility: 'visibility', username: 'username' };
      for (const [k, col] of Object.entries(map)) {
        const v = (dto as Record<string, unknown>)[k];
        if (v !== undefined) { vals.push(v); sets.push(`${col} = $${vals.length}`); }
      }
      vals.push(userId);
      await c.query(`UPDATE user_profiles SET ${sets.join(', ')} WHERE user_id = $${vals.length}`, vals);
      if (dto.username && dto.username !== cur.username) {
        await c.query('INSERT INTO username_history(user_id, username) VALUES ($1,$2)', [userId, cur.username]);   // old names are preserved (blueprint 24.3)
      }
      await audit(c, { actorId: userId, action: 'user.profile_update', entityType: 'user', entityId: userId, details: { fields: Object.keys(dto) } });
      await c.query('COMMIT');
    } catch (e: any) {
      await c.query('ROLLBACK').catch(() => {});
      if (e?.code === '23505') throw new ApiError(409, 'username_taken', 'That username is already taken.');
      throw e;
    } finally { c.release(); }
    return this.me(userId);
  }

  /** Public view of another user's profile, honouring the owner's visibility. Private profiles look nonexistent. */
  async getUser(id: string, viewer: Actor | null) {
    const p = await this.profileRow(id);
    if (!p || p.status === 'deleted') throw new ApiError(404, 'not_found', 'User not found.');
    const isSelf = viewer?.userId === id;
    const isAdmin = viewer ? can(viewer, 'user.manage') : false;
    const visible = isSelf || isAdmin || p.visibility === 'public' || (p.visibility === 'members' && viewer !== null);
    if (!visible) throw new ApiError(404, 'not_found', 'User not found.');
    const pub = { id: p.id, username: p.username, displayName: p.display_name, countryCode: p.country_code, city: p.city, bio: p.bio, avatarUrl: p.avatar_url };
    return isSelf || isAdmin ? { ...pub, status: p.status, visibility: p.visibility, roles: await this.roles(id) } : pub;
  }

  /** Who may grant or revoke a role: platform roles need user.manage; organisation roles need org.members.manage in that organisation (or user.manage). */
  private mayManage(actor: Actor, role: string, scopeId: string | null): boolean {
    const def = roleMatrix[role];
    if (!def) return false;
    if (def.scope === 'platform') return can(actor, 'user.manage');
    if (def.scope === 'organisation') return can(actor, 'user.manage') || (scopeId !== null && can(actor, 'org.members.manage', { organisationId: scopeId }));
    return can(actor, 'user.manage') || (scopeId !== null && can(actor, 'team.manage', { teamId: scopeId }));
  }

  async grantRole(actor: Actor, targetId: string, dto: GrantRoleDto) {
    const problem = validateAssignment({ role: dto.role as RoleCode, scopeId: dto.scopeId });
    if (problem) throw new ApiError(400, 'validation_error', 'Request validation failed', { role: problem });
    if (!this.mayManage(actor, dto.role, dto.scopeId)) throw new ApiError(403, 'forbidden', 'You may not grant this role.');
    const t = (await this.pool.query('SELECT status, guardian_consent FROM users WHERE id = $1', [targetId])).rows[0];
    if (!t || t.status === 'deleted') throw new ApiError(404, 'not_found', 'User not found.');
    if (t.status !== 'active') throw new ApiError(409, 'user_not_active', 'Roles can only be granted to active users.');
    if (['pending', 'denied'].includes(t.guardian_consent) && !ROLES_FOR_UNCONSENTED_MINORS.includes(dto.role))
      throw new ApiError(403, 'guardian_consent_required', 'This account needs guardian consent before it can hold that role.');
    if (roleMatrix[dto.role].scope === 'organisation') {
      const org = await this.pool.query('SELECT 1 FROM organisations WHERE id = $1', [dto.scopeId]);
      if (!org.rowCount) throw new ApiError(400, 'validation_error', 'Request validation failed', { scopeId: 'organisation does not exist' });
      const mem = await this.pool.query('SELECT 1 FROM organisation_members WHERE organisation_id = $1 AND user_id = $2 AND left_at IS NULL', [dto.scopeId, targetId]);
      if (!mem.rowCount) throw new ApiError(409, 'not_a_member', 'Add the user to the organisation before granting an organisation role.');
    }
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query(`INSERT INTO user_roles(user_id, role_code, scope_id, granted_by) VALUES ($1,$2,$3,$4) RETURNING id`, [targetId, dto.role, dto.scopeId, actor.userId]);
      await audit(c, { actorId: actor.userId, action: 'role.grant', entityType: 'user', entityId: targetId, details: { role: dto.role, scopeId: dto.scopeId, assignmentId: r.rows[0].id } });
      await c.query('COMMIT');
      return { id: r.rows[0].id as string };
    } catch (e: any) {
      await c.query('ROLLBACK').catch(() => {});
      if (e?.code === '23505') throw new ApiError(409, 'role_already_granted', 'That role is already granted.');
      if (e?.code === 'P0001') throw new ApiError(400, 'validation_error', 'Request validation failed', { scopeId: String(e.message) });
      throw e;
    } finally { c.release(); }
  }

  async revokeRole(actor: Actor, targetId: string, assignmentId: string) {
    const { rows } = await this.pool.query(`SELECT id, role_code, scope_id FROM user_roles WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, [assignmentId, targetId]);
    const a = rows[0];
    if (!a) throw new ApiError(404, 'not_found', 'Role assignment not found.');
    if (!this.mayManage(actor, a.role_code, a.scope_id)) throw new ApiError(403, 'forbidden', 'You may not revoke this role.');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE user_roles SET revoked_at = now() WHERE id = $1', [assignmentId]);
      await audit(c, { actorId: actor.userId, action: 'role.revoke', entityType: 'user', entityId: targetId, details: { role: a.role_code, scopeId: a.scope_id, assignmentId } });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
}
