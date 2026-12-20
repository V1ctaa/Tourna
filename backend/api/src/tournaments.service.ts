import { Inject, Injectable } from '@nestjs/common';
import { can } from '../../../packages/shared-types/src/index.ts';
import type { Actor } from '../../../packages/shared-types/src/index.ts';
import { DB } from './config.ts';
import type { Pool } from './db.ts';
import { audit } from './audit.ts';
import { ApiError } from './validation.ts';

const FORMATS = ['single_elimination','double_elimination','round_robin','double_round_robin','swiss','league','group_stage','group_knockout','best_of_series','ladder','battle_royale','time_trial','custom'];
const TYPES = ['individual','singles','doubles','teams','mixed_doubles','mixed_teams','multi_team','squad','custom'];
const STATUSES = ['draft','published','registration_open','registration_closed','running','suspended','completed','cancelled'];
const dto = (r: any) => ({ id:r.id, organisationId:r.organisation_id, organisationName:r.organisation_name, name:r.name, description:r.description, gameId:r.game_id, gameSlug:r.game_slug, gameName:r.game_name, gameVersion:r.game_version, rulesetId:r.ruleset_id, competitionType:r.competition_type, format:r.format, status:r.status, visibility:r.visibility, category:r.category, countryCode:r.country_code, venue:r.venue, deliveryMode:r.delivery_mode, season:r.season, minParticipants:r.min_participants, maxParticipants:r.max_participants, registrationOpensAt:r.registration_opens_at, registrationClosesAt:r.registration_closes_at, startsOn:r.starts_on, endsOn:r.ends_on, createdAt:r.created_at, updatedAt:r.updated_at, participantCount:Number(r.participant_count ?? 0) });

@Injectable()
export class TournamentsService {
  constructor(@Inject(DB) private pool: Pool) {}
  private async getRow(id:string) {
    const r = (await this.pool.query(`SELECT t.*,o.name organisation_name,g.slug game_slug,g.name game_name,
      (SELECT count(*)::int FROM tournament_participants p WHERE p.tournament_id=t.id AND p.status IN ('registered','checked_in')) participant_count
      FROM tournaments t JOIN organisations o ON o.id=t.organisation_id JOIN games g ON g.id=t.game_id WHERE t.id=$1`,[id])).rows[0];
    if (!r) throw new ApiError(404,'not_found','Tournament not found.'); return r;
  }
  private async manage(actor:Actor, orgId:string) {
    if (can(actor,'user.manage') || can(actor,'tournament.manage',{organisationId:orgId})) return;
    throw new ApiError(403,'forbidden','You may not manage tournaments for this organisation.');
  }
  async list(_actor:Actor|null, q:{search?:string; mine?:boolean; limit:number}) {
    const {rows}=await this.pool.query(`SELECT t.*,o.name organisation_name,g.slug game_slug,g.name game_name,
      (SELECT count(*)::int FROM tournament_participants p WHERE p.tournament_id=t.id AND p.status IN ('registered','checked_in')) participant_count
      FROM tournaments t JOIN organisations o ON o.id=t.organisation_id JOIN games g ON g.id=t.game_id
      WHERE t.visibility='public' AND t.status <> 'draft'
      AND ($1::text IS NULL OR t.name ILIKE '%'||$1||'%' OR g.name ILIKE '%'||$1||'%')
      ORDER BY t.starts_on NULLS LAST,t.created_at DESC LIMIT $2`,[q.search??null,q.limit]);
    return {items:rows.map(dto)};
  }
  async listMine(actor:Actor, limit:number) {
    const {rows}=await this.pool.query(`SELECT t.*,o.name organisation_name,g.slug game_slug,g.name game_name,
      (SELECT count(*)::int FROM tournament_participants p WHERE p.tournament_id=t.id AND p.status IN ('registered','checked_in')) participant_count
      FROM tournaments t JOIN organisations o ON o.id=t.organisation_id JOIN games g ON g.id=t.game_id
      WHERE (EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id=$1 AND ur.scope_id=t.organisation_id AND ur.revoked_at IS NULL AND ur.role_code IN ('organiser','tournament_supervisor')) OR ($3::boolean AND EXISTS (SELECT 1 FROM user_roles pr WHERE pr.user_id=$1 AND pr.scope_id IS NULL AND pr.role_code='platform_admin' AND pr.revoked_at IS NULL)))
      ORDER BY t.created_at DESC LIMIT $2`,[actor.userId,limit,can(actor,'user.manage')]);
    return {items:rows.map(dto)};
  }
  async get(id:string, actor:Actor|null) {
    const r=await this.getRow(id);
    if (r.visibility!=='public' && !actor) throw new ApiError(404,'not_found','Tournament not found.');
    if (r.visibility!=='public' && actor) {
      if (!can(actor,'user.manage') && !can(actor,'tournament.view_private',{organisationId:r.organisation_id})) throw new ApiError(404,'not_found','Tournament not found.');
    }
    const participants=await this.pool.query(`SELECT id,display_name,seed,status,registered_at FROM tournament_participants WHERE tournament_id=$1 AND status <> 'withdrawn' ORDER BY seed NULLS LAST,registered_at`,[id]);
    const registered = actor ? await this.pool.query(`SELECT 1 FROM tournament_participants WHERE tournament_id=$1 AND user_id=$2 AND status IN ('registered','checked_in')`,[id,actor.userId]) : {rowCount:0};
    return {...dto(r),registeredByCurrentUser:!!registered.rowCount,participants:participants.rows.map(p=>({id:p.id,displayName:p.display_name,seed:p.seed,status:p.status,registeredAt:p.registered_at}))};
  }
  async create(actor:Actor, d:any) {
    if (!can(actor,'user.manage') && !can(actor,'tournament.create',{organisationId:d.organisationId})) throw new ApiError(403,'forbidden','You may not create tournaments for this organisation.');
    const org=await this.pool.query('SELECT 1 FROM organisations WHERE id=$1',[d.organisationId]); if(!org.rowCount) throw new ApiError(404,'not_found','Organisation not found.');
    const game=await this.pool.query('SELECT id FROM games WHERE slug=$1',[d.gameSlug]); if(!game.rowCount) throw new ApiError(400,'unknown_game','Choose a game in the game catalogue.');
    const c=await this.pool.connect(); let id:string;
    try {
      await c.query('BEGIN');
      const r=await c.query(`INSERT INTO tournaments(organisation_id,name,description,game_id,game_version,competition_type,format,visibility,min_participants,max_participants,registration_opens_at,registration_closes_at,starts_on,ends_on,category,country_code,venue,delivery_mode,season,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,[d.organisationId,d.name,d.description??null,game.rows[0].id,d.gameVersion??null,d.competitionType,d.format,d.visibility,d.minParticipants,d.maxParticipants,d.registrationOpensAt??null,d.registrationClosesAt??null,d.startsOn??null,d.endsOn??null,d.category??null,d.countryCode??null,d.venue??null,d.deliveryMode,d.season??null,actor.userId]);
      id=r.rows[0].id;
      await audit(c,{actorId:actor.userId,action:'tournament.create',entityType:'tournament',entityId:id,details:{format:d.format,gameSlug:d.gameSlug}});
      await c.query('COMMIT');
    } catch(e) { await c.query('ROLLBACK').catch(()=>{}); throw e; } finally { c.release(); }
    return this.get(id,actor);
  }
  async update(actor:Actor,id:string,d:any) {
    const old=await this.getRow(id); await this.manage(actor,old.organisation_id);
    if(d.organisationId!==old.organisation_id) throw new ApiError(400,'organisation_immutable','A tournament cannot be moved to another organisation.');
    if(old.status!=='draft') throw new ApiError(409,'tournament_locked','Only draft tournaments can be edited.');
    const gameId=d.gameSlug ? (await this.pool.query('SELECT id FROM games WHERE slug=$1',[d.gameSlug])).rows[0]?.id : old.game_id;
    if(!gameId) throw new ApiError(400,'unknown_game','Choose a game in the game catalogue.');
    await this.pool.query(`UPDATE tournaments SET name=$2,description=$3,game_id=$4,game_version=$5,competition_type=$6,format=$7,visibility=$8,min_participants=$9,max_participants=$10,registration_opens_at=$11,registration_closes_at=$12,starts_on=$13,ends_on=$14,category=$15,country_code=$16,venue=$17,delivery_mode=$18,season=$19,updated_at=now() WHERE id=$1`,[id,d.name,d.description??null,gameId,d.gameVersion??null,d.competitionType,d.format,d.visibility,d.minParticipants,d.maxParticipants,d.registrationOpensAt??null,d.registrationClosesAt??null,d.startsOn??null,d.endsOn??null,d.category??null,d.countryCode??null,d.venue??null,d.deliveryMode,d.season??null]);
    await audit(this.pool,{actorId:actor.userId,action:'tournament.update',entityType:'tournament',entityId:id}); return this.get(id,actor);
  }
  async transition(actor:Actor,id:string,to:string) {
    const old=await this.getRow(id); await this.manage(actor,old.organisation_id);
    if(!STATUSES.includes(to)) throw new ApiError(400,'invalid_status','Unsupported tournament status.');
    const allowed:Record<string,string[]>={draft:['published','cancelled'],published:['registration_open','cancelled'],registration_open:['registration_closed','cancelled'],registration_closed:['registration_open','running','cancelled'],running:['suspended','completed','cancelled'],suspended:['running','cancelled']};
    if(!allowed[old.status]?.includes(to)) throw new ApiError(409,'invalid_transition',`Cannot move a tournament from ${old.status} to ${to}.`);
    if(to==='published' && !can(actor,'user.manage') && !can(actor,'tournament.publish',{organisationId:old.organisation_id})) throw new ApiError(403,'forbidden','You may not publish tournaments for this organisation.');
    if(to==='registration_open' && old.registration_opens_at && new Date(old.registration_opens_at).getTime()>Date.now()) throw new ApiError(409,'registration_not_open_yet','The configured registration opening time has not arrived.');
    if(to==='registration_open' && old.registration_closes_at && new Date(old.registration_closes_at).getTime()<=Date.now()) throw new ApiError(409,'registration_window_expired','The configured registration closing time has passed.');
    if(to==='published' && !old.name) throw new ApiError(409,'incomplete_tournament','Tournament details are incomplete.');
    const c=await this.pool.connect();
    try { await c.query('BEGIN'); await c.query(`UPDATE tournaments SET status=$2,published_at=CASE WHEN $2='published' THEN now() ELSE published_at END,updated_at=now() WHERE id=$1`,[id,to]); await audit(c,{actorId:actor.userId,action:'tournament.status_change',entityType:'tournament',entityId:id,details:{from:old.status,to}}); await c.query('COMMIT'); }
    catch(e:any) { await c.query('ROLLBACK').catch(()=>{}); if(e?.code==='P0001') throw new ApiError(409,'transition_rejected',e.message); throw e; } finally { c.release(); }
    return this.get(id,actor);
  }
  async register(actor:Actor,id:string) {
    const t=await this.getRow(id);
    if(t.status!=='registration_open') throw new ApiError(409,'registration_closed','Registration is not open.');
    if(t.registration_opens_at && new Date(t.registration_opens_at).getTime()>Date.now()) throw new ApiError(409,'registration_not_open_yet','Registration has not opened yet.');
    if(t.registration_closes_at && new Date(t.registration_closes_at).getTime()<=Date.now()) throw new ApiError(409,'registration_closed','The registration deadline has passed.');
    const u=(await this.pool.query(`SELECT p.display_name,u.guardian_consent,u.status FROM users u JOIN user_profiles p ON p.user_id=u.id WHERE u.id=$1`,[actor.userId])).rows[0];
    if(!u || u.status!=='active') throw new ApiError(403,'account_inactive','An active account is required.');
    if(['pending','denied'].includes(u.guardian_consent)) throw new ApiError(403,'guardian_consent_required','Guardian consent is required before registering.');
    const c=await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r=await c.query(`INSERT INTO tournament_participants(tournament_id,user_id,display_name) VALUES($1,$2,$3) RETURNING id,display_name,status,registered_at`,[id,actor.userId,u.display_name]);
      await audit(c,{actorId:actor.userId,action:'tournament.register',entityType:'tournament',entityId:id}); await c.query('COMMIT');
      return {id:r.rows[0].id,displayName:r.rows[0].display_name,status:r.rows[0].status,registeredAt:r.rows[0].registered_at};
    } catch(e:any) { await c.query('ROLLBACK').catch(()=>{}); if(e?.code==='23505') throw new ApiError(409,'already_registered','You are already registered.'); if(e?.code==='P0001') throw new ApiError(409,'registration_rejected',e.message); throw e; } finally { c.release(); }
  }
  async withdraw(actor:Actor,id:string) {
    const t=await this.getRow(id);
    if(!['registration_open','registration_closed'].includes(t.status)) throw new ApiError(409,'withdrawal_closed','Registration cannot be withdrawn after the tournament starts or ends.');
    const c=await this.pool.connect();
    try { await c.query('BEGIN'); const r=await c.query(`UPDATE tournament_participants SET status='withdrawn' WHERE tournament_id=$1 AND user_id=$2 AND status IN ('registered','checked_in') RETURNING id`,[id,actor.userId]); if(!r.rowCount) throw new ApiError(404,'registration_not_found','Active registration not found.'); await audit(c,{actorId:actor.userId,action:'tournament.withdraw',entityType:'tournament',entityId:id}); await c.query('COMMIT'); return {withdrawn:true}; }
    catch(e) { await c.query('ROLLBACK').catch(()=>{}); throw e; } finally { c.release(); }
  }
}

export const TOURNAMENT_FORMATS=FORMATS;
export const TOURNAMENT_TYPES=TYPES;
