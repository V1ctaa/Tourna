// Request validation. Strict: unknown fields are rejected (no mass assignment), every field is checked, errors list all problems.
import { roleCodes } from '../../../packages/shared-types/src/index.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  fields?: Record<string, string>;
  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.status = status; this.code = code; this.fields = fields;
  }
}
const fail = (fields: Record<string, string>) => new ApiError(400, 'validation_error', 'Request validation failed', fields);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME = /^[A-Za-z0-9_]{3,30}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID.test(s);

function obj(body: unknown, allowed: string[], errors: Record<string, string>): Record<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw fail({ _body: 'a JSON object is required' });
  const o = body as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!allowed.includes(k)) errors[k] = 'unknown field';
  return o;
}
const str = (o: Record<string, unknown>, k: string, errors: Record<string, string>, opts: { required?: boolean; min?: number; max: number; pattern?: RegExp; patternMsg?: string }): string | undefined => {
  const v = o[k];
  if (v === undefined || v === null) { if (opts.required) errors[k] = 'required'; return undefined; }
  if (typeof v !== 'string') { errors[k] = 'must be a string'; return undefined; }
  if (opts.min !== undefined && v.length < opts.min) { errors[k] = `must be at least ${opts.min} characters`; return undefined; }
  if (v.length > opts.max) { errors[k] = `must be at most ${opts.max} characters`; return undefined; }
  if (opts.pattern && !opts.pattern.test(v)) { errors[k] = opts.patternMsg ?? 'invalid format'; return undefined; }
  return v;
};
const finish = (errors: Record<string, string>) => { if (Object.keys(errors).length) throw fail(errors); };

/** True when the date string is a real calendar date between 1900-01-01 and today. */
export function validDob(s: string, today = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
  return s >= '1900-01-01' && d.getTime() <= today.getTime();
}
export function isMinor(dob: string | undefined, today = new Date()): boolean {
  if (!dob) return false;
  const [y, m, d] = dob.split('-').map(Number);
  let age = today.getUTCFullYear() - y;
  if (today.getUTCMonth() + 1 < m || (today.getUTCMonth() + 1 === m && today.getUTCDate() < d)) age--;
  return age < 18;
}

export interface RegisterDto { email: string; password: string; username: string; displayName: string; countryCode?: string; dateOfBirth?: string; guardianEmail?: string }
export function parseRegister(body: unknown): RegisterDto {
  const e: Record<string, string> = {};
  const o = { ...obj(body, ['email', 'password', 'username', 'displayName', 'countryCode', 'dateOfBirth', 'guardianEmail'], e) };
  if (typeof o.email === 'string') o.email = o.email.trim();
  if (typeof o.guardianEmail === 'string') o.guardianEmail = o.guardianEmail.trim();   // trim before the format check, never mutating the caller's object
  const email = str(o, 'email', e, { required: true, max: 254, pattern: EMAIL, patternMsg: 'must be a valid email address' });
  const password = str(o, 'password', e, { required: true, min: 10, max: 200 });
  const username = str(o, 'username', e, { required: true, pattern: USERNAME, patternMsg: '3-30 letters, digits or underscores', max: 30 });
  const displayName = str(o, 'displayName', e, { required: true, min: 1, max: 80 });
  const countryCode = str(o, 'countryCode', e, { max: 2, min: 2, pattern: /^[A-Za-z]{2}$/, patternMsg: 'must be a 2-letter country code' });
  const dateOfBirth = str(o, 'dateOfBirth', e, { max: 10 });
  let guardianEmail = str(o, 'guardianEmail', e, { max: 254, pattern: EMAIL, patternMsg: 'must be a valid email address' });
  if (dateOfBirth !== undefined && !validDob(dateOfBirth)) e.dateOfBirth = 'must be a real date (YYYY-MM-DD) in the past';
  if (displayName !== undefined && displayName.trim().length === 0) e.displayName = 'must not be blank';
  if (dateOfBirth !== undefined && !e.dateOfBirth && isMinor(dateOfBirth)) {
    if (!guardianEmail) e.guardianEmail = 'a parent or guardian email is required for people under 18';
    else if (email && guardianEmail.toLowerCase() === email.trim().toLowerCase()) e.guardianEmail = 'must be different from your own email';
  } else guardianEmail = undefined;   // adults: ignored, never stored
  finish(e);
  return { email: email!.trim().toLowerCase(), password: password!, username: username!, displayName: displayName!.trim(), countryCode: countryCode?.toUpperCase(), dateOfBirth, guardianEmail: guardianEmail?.toLowerCase() };
}

export interface LoginDto { email: string; password: string; device?: string }
export function parseLogin(body: unknown): LoginDto {
  const e: Record<string, string> = {};
  const o = obj(body, ['email', 'password', 'device'], e);
  const email = str(o, 'email', e, { required: true, max: 254 });
  const password = str(o, 'password', e, { required: true, max: 200 });
  const device = str(o, 'device', e, { max: 100 });
  finish(e);
  return { email: email!.trim().toLowerCase(), password: password!, device };
}

export interface PatchMeDto { displayName?: string; bio?: string; city?: string; countryCode?: string; visibility?: 'private' | 'members' | 'public'; username?: string }
export function parsePatchMe(body: unknown): PatchMeDto {
  const e: Record<string, string> = {};
  const o = obj(body, ['displayName', 'bio', 'city', 'countryCode', 'visibility', 'username'], e);
  const out: PatchMeDto = {};
  const displayName = str(o, 'displayName', e, { min: 1, max: 80 }); if (displayName !== undefined) out.displayName = displayName.trim();
  if (displayName !== undefined && displayName.trim().length === 0) e.displayName = 'must not be blank';
  const bio = str(o, 'bio', e, { max: 500 }); if (bio !== undefined) out.bio = bio;
  const city = str(o, 'city', e, { max: 80 }); if (city !== undefined) out.city = city;
  const cc = str(o, 'countryCode', e, { min: 2, max: 2, pattern: /^[A-Za-z]{2}$/, patternMsg: 'must be a 2-letter country code' }); if (cc !== undefined) out.countryCode = cc.toUpperCase();
  const username = str(o, 'username', e, { pattern: USERNAME, patternMsg: '3-30 letters, digits or underscores', max: 30 }); if (username !== undefined) out.username = username;
  const vis = str(o, 'visibility', e, { max: 10 });
  if (vis !== undefined) { if (['private', 'members', 'public'].includes(vis)) out.visibility = vis as PatchMeDto['visibility']; else e.visibility = 'must be private, members or public'; }
  if (Object.keys(o).length === 0) e._body = 'at least one field is required';
  finish(e);
  return out;
}

export interface GrantRoleDto { role: string; scopeId: string | null }
export function parseGrantRole(body: unknown): GrantRoleDto {
  const e: Record<string, string> = {};
  const o = obj(body, ['role', 'scopeId'], e);
  const role = str(o, 'role', e, { required: true, max: 50 });
  if (role !== undefined && !(roleCodes as string[]).includes(role)) e.role = `must be one of: ${roleCodes.join(', ')}`;
  let scopeId: string | null = null;
  if (o.scopeId !== undefined && o.scopeId !== null) { if (isUuid(o.scopeId)) scopeId = o.scopeId; else e.scopeId = 'must be a UUID'; }
  finish(e);
  return { role: role!, scopeId };
}

export const ORG_KINDS = ['club', 'gaming_org', 'school', 'university', 'community', 'federation', 'national_association', 'organiser', 'academy', 'corporate'] as const;
export interface CreateOrgDto { name: string; kind: (typeof ORG_KINDS)[number]; countryCode?: string }
export function parseCreateOrg(body: unknown): CreateOrgDto {
  const e: Record<string, string> = {};
  const o = obj(body, ['name', 'kind', 'countryCode'], e);
  const name = str(o, 'name', e, { required: true, min: 2, max: 100 });
  const kind = str(o, 'kind', e, { required: true, max: 30 });
  if (kind !== undefined && !(ORG_KINDS as readonly string[]).includes(kind)) e.kind = `must be one of: ${ORG_KINDS.join(', ')}`;
  const cc = str(o, 'countryCode', e, { min: 2, max: 2, pattern: /^[A-Za-z]{2}$/, patternMsg: 'must be a 2-letter country code' });
  if (name !== undefined && name.trim().length < 2) e.name = 'must be at least 2 characters';
  finish(e);
  return { name: name!.trim().replace(/\s+/g, ' '), kind: kind as CreateOrgDto['kind'], countryCode: cc?.toUpperCase() };
}
export function parseAddMember(body: unknown): { userId?: string; username?: string } {
  const e: Record<string, string> = {};
  const o = obj(body, ['userId', 'username'], e);
  const hasId = o.userId !== undefined, hasName = o.username !== undefined;
  if (hasId === hasName) e.userId = 'send exactly one of userId or username';
  else if (hasId && !isUuid(o.userId)) e.userId = 'must be a UUID';
  else if (hasName && !(typeof o.username === 'string' && USERNAME.test(o.username))) e.username = '3-30 letters, digits or underscores';
  finish(e);
  return hasId ? { userId: o.userId as string } : { username: o.username as string };
}
export function parseVerifyEmail(body: unknown): { token: string } {
  const e: Record<string, string> = {};
  const o = obj(body, ['token'], e);
  const token = str(o, 'token', e, { required: true, min: 20, max: 200, pattern: /^[A-Za-z0-9_-]+$/, patternMsg: 'invalid token' });
  finish(e);
  return { token: token! };
}
export function parsePage(limit: unknown, cursor: unknown): { limit: number; cursor: string | null } {
  const e: Record<string, string> = {};
  let l = 20;
  if (limit !== undefined) { const n = Number(limit); if (!Number.isInteger(n) || n < 1 || n > 100) e.limit = 'must be an integer from 1 to 100'; else l = n; }
  let c: string | null = null;
  if (cursor !== undefined) { if (isUuid(cursor)) c = cursor; else e.cursor = 'invalid cursor'; }
  finish(e);
  return { limit: l, cursor: c };
}

const CODE = /^\d{6}$/;
export interface SecondFactor { code?: string; recoveryCode?: string }
function secondFactor(o: Record<string, unknown>, e: Record<string, string>): SecondFactor {
  const code = str(o, 'code', e, { max: 6, min: 6, pattern: CODE, patternMsg: 'must be 6 digits' });
  const recoveryCode = str(o, 'recoveryCode', e, { max: 32, min: 8, pattern: /^[A-Za-z0-9 -]+$/, patternMsg: 'invalid recovery code' });
  if (code === undefined && recoveryCode === undefined && !e.code && !e.recoveryCode) e.code = 'a code or a recovery code is required';
  if (code !== undefined && recoveryCode !== undefined) e.recoveryCode = 'send either code or recoveryCode, not both';
  return { code, recoveryCode };
}
export function parseMfaConfirm(body: unknown): { code: string } {
  const e: Record<string, string> = {}; const o = obj(body, ['code'], e);
  const code = str(o, 'code', e, { required: true, min: 6, max: 6, pattern: CODE, patternMsg: 'must be 6 digits' });
  finish(e); return { code: code! };
}
export function parseMfaVerify(body: unknown): SecondFactor & { mfaToken: string } {
  const e: Record<string, string> = {}; const o = obj(body, ['mfaToken', 'code', 'recoveryCode'], e);
  const mfaToken = str(o, 'mfaToken', e, { required: true, min: 20, max: 200, pattern: /^[A-Za-z0-9_-]+$/, patternMsg: 'invalid token' });
  const sf = secondFactor(o, e); finish(e); return { mfaToken: mfaToken!, ...sf };
}
export function parseMfaDisable(body: unknown): SecondFactor & { password: string } {
  const e: Record<string, string> = {}; const o = obj(body, ['password', 'code', 'recoveryCode'], e);
  const password = str(o, 'password', e, { required: true, max: 200 });
  const sf = secondFactor(o, e); finish(e); return { password: password!, ...sf };
}

export function parseGuardianToken(body: unknown): { token: string } {
  const e: Record<string, string> = {}; const o = obj(body, ['token'], e);
  const token = str(o, 'token', e, { required: true, min: 20, max: 200, pattern: /^[A-Za-z0-9_-]+$/, patternMsg: 'invalid token' }); finish(e); return { token: token! };
}
export function parseGuardianDecision(body: unknown): { token: string; decision: 'approve' | 'decline' } {
  const e: Record<string, string> = {}; const o = obj(body, ['token', 'decision'], e);
  const token = str(o, 'token', e, { required: true, min: 20, max: 200, pattern: /^[A-Za-z0-9_-]+$/, patternMsg: 'invalid token' });
  const decision = str(o, 'decision', e, { required: true, max: 10 });
  if (decision !== undefined && decision !== 'approve' && decision !== 'decline') e.decision = 'must be approve or decline';
  finish(e); return { token: token!, decision: decision as 'approve' | 'decline' };
}
export function parseDeleteAccount(body: unknown): SecondFactor & { password: string } {
  const e: Record<string, string> = {}; const o = obj(body, ['password', 'code', 'recoveryCode'], e);
  const password = str(o, 'password', e, { required: true, max: 200 });
  const code = str(o, 'code', e, { max: 6, min: 6, pattern: CODE, patternMsg: 'must be 6 digits' });
  const recoveryCode = str(o, 'recoveryCode', e, { max: 32, min: 8, pattern: /^[A-Za-z0-9 -]+$/, patternMsg: 'invalid recovery code' });
  if (code !== undefined && recoveryCode !== undefined) e.recoveryCode = 'send either code or recoveryCode, not both';
  finish(e); return { password: password!, code, recoveryCode };
}
export function parseSuspend(body: unknown): { reason: string } {
  const e: Record<string, string> = {}; const o = obj(body, ['reason'], e);
  const reason = str(o, 'reason', e, { required: true, min: 3, max: 200 });
  if (reason !== undefined && reason.trim().length < 3) e.reason = 'must be at least 3 characters'; finish(e); return { reason: reason!.trim() };
}
export function parseAdminUserQuery(q: Record<string, unknown>): { q: string | null; status: string | null; limit: number; cursor: string | null } {
  const e: Record<string, string> = {}; const page = (() => { try { return parsePage(q.limit, q.cursor); } catch (x) { Object.assign(e, (x as ApiError).fields); return { limit: 20, cursor: null }; } })();
  let text: string | null = null; if (q.q !== undefined) { if (typeof q.q === 'string' && q.q.length <= 100) text = q.q.trim() || null; else e.q = 'must be at most 100 characters'; }
  let status: string | null = null; if (q.status !== undefined && q.status !== '') { if (typeof q.status === 'string' && ['active', 'suspended', 'deleted'].includes(q.status)) status = q.status; else e.status = 'must be active, suspended or deleted'; }
  finish(e); return { q: text, status, limit: page.limit, cursor: page.cursor };
}
export function parseAuditQuery(q: Record<string, unknown>): { limit: number; before: number | null; action: string | null } {
  const e: Record<string, string> = {}; let limit = 50, before: number | null = null, action: string | null = null;
  if (q.limit !== undefined) { const n = Number(q.limit); if (!Number.isInteger(n) || n < 1 || n > 200) e.limit = 'must be an integer from 1 to 200'; else limit = n; }
  if (q.before !== undefined) { const n = Number(q.before); if (!Number.isInteger(n) || n < 1) e.before = 'invalid cursor'; else before = n; }
  if (q.action !== undefined && q.action !== '') { if (typeof q.action === 'string' && /^[a-z_.]{1,50}$/.test(q.action)) action = q.action; else e.action = 'invalid action'; }
  finish(e); return { limit, before, action };
}

export function parseAdminOrgQuery(q: Record<string, unknown>): { q: string | null; verified: boolean | null; limit: number; cursor: string | null } {
  const e: Record<string, string> = {};
  const page = (() => { try { return parsePage(q.limit, q.cursor); } catch (x) { Object.assign(e, (x as ApiError).fields); return { limit: 20, cursor: null }; } })();
  let text: string | null = null; if (q.q !== undefined) { if (typeof q.q === 'string' && q.q.length <= 100) text = q.q.trim() || null; else e.q = 'must be at most 100 characters'; }
  let verified: boolean | null = null; if (q.verified !== undefined && q.verified !== '') { if (q.verified === 'true') verified = true; else if (q.verified === 'false') verified = false; else e.verified = 'must be true or false'; }
  finish(e); return { q: text, verified, limit: page.limit, cursor: page.cursor };
}

const TOURNAMENT_FORMATS = ['single_elimination','double_elimination','round_robin','double_round_robin','swiss','league','group_stage','group_knockout','best_of_series','ladder','battle_royale','time_trial','custom'];
const TOURNAMENT_TYPES = ['individual','singles','doubles','teams','mixed_doubles','mixed_teams','multi_team','squad','custom'];
export interface TournamentDto {
  organisationId:string; name:string; description?:string; gameSlug:string; gameVersion?:string;
  competitionType:string; format:string; visibility:'private'|'invite_only'|'public';
  minParticipants:number; maxParticipants:number; registrationOpensAt?:string; registrationClosesAt?:string;
  startsOn?:string; endsOn?:string; category?:string; countryCode?:string; venue?:string;
  deliveryMode:'online'|'in_person'|'hybrid'; season?:string;
}
export function parseTournament(body:unknown):TournamentDto {
  const errors:Record<string,string>={};
  const allowed=['organisationId','name','description','gameSlug','gameVersion','competitionType','format','visibility','minParticipants','maxParticipants','registrationOpensAt','registrationClosesAt','startsOn','endsOn','category','countryCode','venue','deliveryMode','season'];
  const o=obj(body,allowed,errors);
  const text=(k:string,max:number,required=false)=>str(o,k,errors,{required,max,min:required?1:0});
  const organisationId=text('organisationId',36,true); if(organisationId && !isUuid(organisationId)) errors.organisationId='must be a UUID';
  const name=text('name',120,true); if(name && !name.trim()) errors.name='must not be blank';
  const description=text('description',3000), gameSlug=text('gameSlug',80,true), gameVersion=text('gameVersion',80);
  if(gameSlug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(gameSlug)) errors.gameSlug='must be a catalogue slug using lowercase letters, digits and hyphens';
  const competitionType=text('competitionType',30,true), format=text('format',30,true), visibility=text('visibility',20,true) as TournamentDto['visibility'];
  if(competitionType && !TOURNAMENT_TYPES.includes(competitionType)) errors.competitionType='unsupported competition type';
  if(format && !TOURNAMENT_FORMATS.includes(format)) errors.format='unsupported competition format';
  if(visibility && !['private','public'].includes(visibility)) errors.visibility='must be private or public';
  const integer=(k:string,def:number)=>{const v=o[k]===undefined?def:o[k]; if(!Number.isInteger(v)||Number(v)<(k==='minParticipants'?2:1)||Number(v)>10000){errors[k]='must be a valid integer';return def;} return Number(v);};
  const minParticipants=integer('minParticipants',2),maxParticipants=integer('maxParticipants',64); if(maxParticipants<minParticipants) errors.maxParticipants='must be at least minParticipants';
  const date=(k:string)=>{const v=text(k,40); if(v!==undefined && Number.isNaN(Date.parse(v))) errors[k]='must be a valid date/time'; return v;};
  const registrationOpensAt=date('registrationOpensAt'),registrationClosesAt=date('registrationClosesAt');
  const startsOn=text('startsOn',10),endsOn=text('endsOn',10);
  for(const k of ['startsOn','endsOn']) if(o[k]!==undefined) { const v=String(o[k]); const parsed=new Date(`${v}T00:00:00Z`); if(typeof o[k]!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==v) errors[k]='must be a real calendar date in YYYY-MM-DD format'; }
  if(startsOn && endsOn && endsOn<startsOn) errors.endsOn='must not be before startsOn';
  if(registrationOpensAt&&registrationClosesAt&&Date.parse(registrationClosesAt)<=Date.parse(registrationOpensAt)) errors.registrationClosesAt='must be after registrationOpensAt';
  const category=text('category',80),countryCode=text('countryCode',2),venue=text('venue',160),season=text('season',40);
  if(countryCode && !/^[A-Za-z]{2}$/.test(countryCode)) errors.countryCode='must be a two-letter country code';
  const deliveryMode=text('deliveryMode',20) as TournamentDto['deliveryMode'] ?? 'online';
  if(!['online','in_person','hybrid'].includes(deliveryMode)) errors.deliveryMode='must be online, in_person or hybrid';
  finish(errors);
  return {organisationId:organisationId!,name:name!.trim(),description,gameSlug:gameSlug!,gameVersion,competitionType:competitionType!,format:format!,visibility,minParticipants,maxParticipants,registrationOpensAt,registrationClosesAt,startsOn,endsOn,category,countryCode:countryCode?.toUpperCase(),venue,deliveryMode,season};
}
