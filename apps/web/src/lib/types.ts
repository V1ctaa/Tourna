export interface RoleAssignment { id: string; role: string; scopeId: string | null }
export interface Me {
  id: string; email: string; status: string; emailVerified: boolean; mfaEnabled: boolean; guardianConsent: string;
  profile: { username: string; displayName: string; countryCode: string | null; city: string | null; bio: string | null; visibility: string };
  roles: RoleAssignment[];
}
export interface OrgSummary { id: string; name: string; kind: string; countryCode: string | null; verified: boolean; roles?: string[]; memberCount?: number }
