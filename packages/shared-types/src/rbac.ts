import matrix from '../rbac-matrix.json' with { type: 'json' };

export type Scope = 'platform' | 'organisation' | 'team';
export type RoleCode = keyof typeof matrix.roles;
export type PermissionCode = keyof typeof matrix.permissions;

/** A role held by a user, bound to the scope instance it applies to. */
export interface RoleAssignment {
  role: RoleCode;
  /** Required for organisation/team roles; must be null for platform roles. */
  scopeId: string | null;
}

export interface Actor {
  userId: string;
  status: 'active' | 'suspended' | 'deleted';
  roles: RoleAssignment[];
  /** True when the signed-in user has confirmed two-factor authentication. Roles marked requiresMfa are inert without it. */
  mfa?: boolean;
}

/** The thing being acted on. Organisation isolation (blueprint rule 6) is enforced from this. */
export interface Resource {
  organisationId?: string | null;
  teamId?: string | null;
}

export const roleMatrix = matrix.roles as Record<string, { scope: Scope; permissions: string[]; requiresMfa?: boolean }>;
export const permissionCodes = Object.keys(matrix.permissions) as PermissionCode[];
export const roleCodes = Object.keys(matrix.roles) as RoleCode[];

/**
 * Deterministic authorisation check. Deny by default.
 * - Suspended/deleted actors can do nothing.
 * - Platform roles apply everywhere.
 * - Organisation roles apply only to resources of the same organisation.
 * - Team roles apply only to resources of the same team.
 */
export function can(actor: Actor, permission: PermissionCode, resource: Resource = {}): boolean {
  if (actor.status !== 'active') return false;
  for (const a of actor.roles) {
    const def = roleMatrix[a.role];
    if (!def || !def.permissions.includes(permission)) continue;
    if (def.requiresMfa && actor.mfa !== true) continue;   // e.g. platform administrators must use two-factor authentication
    if (def.scope === 'platform') return true;
    if (a.scopeId == null) continue; // malformed assignment never grants access
    if (def.scope === 'organisation' && resource.organisationId === a.scopeId) return true;
    if (def.scope === 'team' && resource.teamId === a.scopeId) return true;
  }
  return false;
}

/** Validates assignments before they are stored. Returns an error string or null. */
export function validateAssignment(a: RoleAssignment): string | null {
  const def = roleMatrix[a.role];
  if (!def) return `unknown role ${a.role}`;
  if (def.scope === 'platform' && a.scopeId !== null) return 'platform roles must not have a scopeId';
  if (def.scope !== 'platform' && !a.scopeId) return `${def.scope} role requires a scopeId`;
  return null;
}
