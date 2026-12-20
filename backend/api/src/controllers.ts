import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { AuthService } from './auth.service.ts';
import { UsersService } from './users.service.ts';
import { OrganisationsService } from './orgs.service.ts';
import { EmailVerificationService } from './email.service.ts';
import { MfaService } from './mfa.service.ts';
import { IdempotencyInterceptor } from './idempotency.ts';
import { GuardianService } from './guardian.service.ts';
import { AccountService } from './account.service.ts';
import { AdminService } from './admin.service.ts';
import { TournamentsService } from './tournaments.service.ts';
import { AuthGuard, OptionalAuthGuard } from './auth.guard.ts';
import type { AuthedRequest } from './auth.guard.ts';
import { ApiError, isUuid, parseAddMember, parseAdminOrgQuery, parseAdminUserQuery, parseAuditQuery, parseCreateOrg, parseDeleteAccount, parseGrantRole, parseGuardianDecision, parseGuardianToken, parseSuspend, parseLogin, parseMfaConfirm, parseMfaDisable, parseMfaVerify, parsePage, parsePatchMe, parseRegister, parseVerifyEmail, parseTournament } from './validation.ts';

const need = (req: AuthedRequest) => req.auth!;
const uuidParam = (v: string, name: string) => { if (!isUuid(v)) throw new ApiError(400, 'validation_error', 'Request validation failed', { [name]: 'must be a UUID' }); return v; };

@Controller('api/v1/auth')
export class AuthController {
  constructor(@Inject(AuthService) private auth: AuthService, @Inject(UsersService) private users: UsersService, @Inject(EmailVerificationService) private email: EmailVerificationService, @Inject(MfaService) private mfa: MfaService) {}

  @Post('register')
  @HttpCode(201)
  async register(@Body() body: unknown, @Req() req: AuthedRequest) {
    const dto = parseRegister(body);
    const r = await this.auth.register(dto, req.ip ?? 'unknown', req.headers['user-agent']?.toString().slice(0, 100));
    return { token: r.session.token, expiresAt: r.session.expiresAt, user: await this.users.me(r.userId) };
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: AuthedRequest) {
    const dto = parseLogin(body);
    const r = await this.auth.login(dto, req.ip ?? 'unknown');
    if (r.mfaRequired) return { mfaRequired: true, mfaToken: r.challenge.mfaToken, expiresAt: r.challenge.expiresAt };
    return { token: r.session.token, expiresAt: r.session.expiresAt, user: await this.users.me(r.userId) };
  }

  @Post('mfa/verify')
  @HttpCode(200)
  async mfaVerify(@Body() body: unknown) {
    const dto = parseMfaVerify(body);
    const r = await this.auth.completeMfaLogin(dto.mfaToken, { code: dto.code, recoveryCode: dto.recoveryCode });
    return { token: r.session.token, expiresAt: r.session.expiresAt, user: await this.users.me(r.userId) };
  }

  @Post('mfa/setup')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  mfaSetup(@Req() req: AuthedRequest) { return this.mfa.setup(need(req).actor.userId); }

  @Post('mfa/confirm')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  mfaConfirm(@Body() body: unknown, @Req() req: AuthedRequest) { return this.mfa.confirm(need(req).actor.userId, parseMfaConfirm(body).code); }

  @Post('mfa/recovery-codes')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  mfaRecovery(@Body() body: unknown, @Req() req: AuthedRequest) { return this.mfa.regenerateRecoveryCodes(need(req).actor.userId, parseMfaConfirm(body).code); }

  @Post('mfa/disable')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async mfaDisable(@Body() body: unknown, @Req() req: AuthedRequest) {
    const dto = parseMfaDisable(body);
    await this.mfa.disable(need(req).actor.userId, dto.password, { code: dto.code, recoveryCode: dto.recoveryCode }, need(req).sessionId);
  }

  @Post('verify-email')
  @HttpCode(204)
  async verifyEmail(@Body() body: unknown) { await this.email.verify(parseVerifyEmail(body).token); }

  @Post('resend-verification')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async resend(@Req() req: AuthedRequest) { await this.email.resend(need(req).actor.userId); }

  @Post('logout')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async logout(@Req() req: AuthedRequest) { await this.auth.logout(need(req)); }
}

@Controller('api/v1/users')
export class UsersController {
  constructor(@Inject(UsersService) private users: UsersService, @Inject(AccountService) private account: AccountService, @Inject(GuardianService) private guardian: GuardianService) {}

  @Get('me')
  @UseGuards(AuthGuard)
  me(@Req() req: AuthedRequest) { return this.users.me(need(req).actor.userId); }

  @Patch('me')
  @UseGuards(AuthGuard)
  patchMe(@Body() body: unknown, @Req() req: AuthedRequest) { return this.users.patchMe(need(req).actor.userId, parsePatchMe(body)); }

  @Get('me/export')
  @UseGuards(AuthGuard)
  exportMe(@Req() req: AuthedRequest) { return this.account.export(need(req).actor.userId); }

  @Delete('me')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async deleteMe(@Body() body: unknown, @Req() req: AuthedRequest) {
    const dto = parseDeleteAccount(body);
    await this.account.delete(need(req).actor.userId, dto.password, { code: dto.code, recoveryCode: dto.recoveryCode }, need(req).sessionId);
  }

  @Post('me/guardian-consent/resend')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async resendGuardian(@Req() req: AuthedRequest) { await this.guardian.resend(need(req).actor.userId); }

  @Get(':id')
  @UseGuards(OptionalAuthGuard)
  get(@Param('id') id: string, @Req() req: AuthedRequest) { return this.users.getUser(uuidParam(id, 'id'), req.auth?.actor ?? null); }

  @Post(':id/roles')
  @UseGuards(AuthGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(201)
  grant(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    return this.users.grantRole(need(req).actor, uuidParam(id, 'id'), parseGrantRole(body));
  }

  @Delete(':id/roles/:assignmentId')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async revoke(@Param('id') id: string, @Param('assignmentId') assignmentId: string, @Req() req: AuthedRequest) {
    await this.users.revokeRole(need(req).actor, uuidParam(id, 'id'), uuidParam(assignmentId, 'assignmentId'));
  }
}

@Controller('api/v1/organisations')
export class OrganisationsController {
  constructor(@Inject(OrganisationsService) private orgs: OrganisationsService) {}

  @Post()
  @UseGuards(AuthGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(201)
  create(@Body() body: unknown, @Req() req: AuthedRequest) { return this.orgs.create(need(req).actor, parseCreateOrg(body)); }

  @Get('mine')
  @UseGuards(AuthGuard)
  mine(@Req() req: AuthedRequest) { return this.orgs.mine(need(req).actor.userId); }

  @Get(':id')
  get(@Param('id') id: string) { return this.orgs.get(uuidParam(id, 'id')); }

  @Post(':id/verify')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  verify(@Param('id') id: string, @Req() req: AuthedRequest) { return this.orgs.verify(need(req).actor, uuidParam(id, 'id')); }

  @Get(':id/members')
  @UseGuards(AuthGuard)
  members(@Param('id') id: string, @Query('limit') limit: string | undefined, @Query('cursor') cursor: string | undefined, @Req() req: AuthedRequest) {
    const page = parsePage(limit, cursor);
    return this.orgs.listMembers(need(req).actor, uuidParam(id, 'id'), page.limit, page.cursor);
  }

  @Post(':id/members')
  @UseGuards(AuthGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(201)
  addMember(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) { return this.orgs.addMember(need(req).actor, uuidParam(id, 'id'), parseAddMember(body)); }

  @Delete(':id/members/:userId')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async removeMember(@Param('id') id: string, @Param('userId') userId: string, @Req() req: AuthedRequest) {
    await this.orgs.removeMember(need(req).actor, uuidParam(id, 'id'), uuidParam(userId, 'userId'));
  }
}

@Controller('api/v1/guardian-consent')
export class GuardianController {
  constructor(@Inject(GuardianService) private guardian: GuardianService) {}

  @Post('lookup')
  @HttpCode(200)
  lookup(@Body() body: unknown) { return this.guardian.lookup(parseGuardianToken(body).token); }

  @Post('decision')
  @HttpCode(204)
  async decide(@Body() body: unknown) { const d = parseGuardianDecision(body); await this.guardian.decide(d.token, d.decision); }
}

@Controller('api/v1/admin')
@UseGuards(AuthGuard)
export class AdminController {
  constructor(@Inject(AdminService) private admin: AdminService) {}

  @Get('users')
  users(@Query() q: Record<string, unknown>, @Req() req: AuthedRequest) { return this.admin.listUsers(need(req).actor, parseAdminUserQuery(q)); }

  @Post('users/:id/suspend')
  @HttpCode(204)
  async suspend(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) { await this.admin.suspend(need(req).actor, uuidParam(id, 'id'), parseSuspend(body).reason); }

  @Post('users/:id/reactivate')
  @HttpCode(204)
  async reactivate(@Param('id') id: string, @Req() req: AuthedRequest) { await this.admin.reactivate(need(req).actor, uuidParam(id, 'id')); }

  @Get('audit')
  audit(@Query() q: Record<string, unknown>, @Req() req: AuthedRequest) { return this.admin.auditLog(need(req).actor, parseAuditQuery(q)); }

  @Get('organisations')
  orgs(@Query() q: Record<string, unknown>, @Req() req: AuthedRequest) { return this.admin.listOrganisations(need(req).actor, parseAdminOrgQuery(q)); }
}


@Controller('api/v1/tournaments')
export class TournamentsController {
  constructor(@Inject(TournamentsService) private tournaments:TournamentsService) {}
  @Get()
  @UseGuards(OptionalAuthGuard)
  list(@Query('search') search:string|undefined,@Query('limit') limit:string|undefined) {
    const n=limit===undefined?50:Number(limit); if(!Number.isInteger(n)||n<1||n>100) throw new ApiError(400,'validation_error','limit must be between 1 and 100');
    if(search!==undefined&&search.length>100) throw new ApiError(400,'validation_error','search must be at most 100 characters');
    return this.tournaments.list(null,{search,limit:n});
  }
  @Get('mine')
  @UseGuards(AuthGuard)
  mine(@Req() req:AuthedRequest,@Query('limit') limit:string|undefined) {
    const n=limit===undefined?50:Number(limit); if(!Number.isInteger(n)||n<1||n>100) throw new ApiError(400,'validation_error','limit must be between 1 and 100');
    return this.tournaments.listMine(need(req).actor,n);
  }
  @Get(':id')
  @UseGuards(OptionalAuthGuard)
  get(@Param('id') id:string,@Req() req:AuthedRequest) { return this.tournaments.get(uuidParam(id,'id'),req.auth?.actor??null); }
  @Post()
  @UseGuards(AuthGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(201)
  create(@Body() body:unknown,@Req() req:AuthedRequest) { return this.tournaments.create(need(req).actor,parseTournament(body)); }
  @Patch(':id')
  @UseGuards(AuthGuard)
  @UseInterceptors(IdempotencyInterceptor)
  update(@Param('id') id:string,@Body() body:unknown,@Req() req:AuthedRequest) { return this.tournaments.update(need(req).actor,uuidParam(id,'id'),parseTournament(body)); }
  @Post(':id/status')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  transition(@Param('id') id:string,@Body() body:unknown,@Req() req:AuthedRequest) {
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body as object).length!==1||typeof (body as any).status!=='string') throw new ApiError(400,'validation_error','Send only a status field.');
    return this.tournaments.transition(need(req).actor,uuidParam(id,'id'),(body as any).status);
  }
  @Post(':id/registrations')
  @UseGuards(AuthGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(201)
  register(@Param('id') id:string,@Req() req:AuthedRequest) { return this.tournaments.register(need(req).actor,uuidParam(id,'id')); }
  @Delete(':id/registrations/me')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  withdraw(@Param('id') id:string,@Req() req:AuthedRequest) { return this.tournaments.withdraw(need(req).actor,uuidParam(id,'id')); }
}
