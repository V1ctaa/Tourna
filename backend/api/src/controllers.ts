import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service.ts';
import { UsersService } from './users.service.ts';
import { AuthGuard, OptionalAuthGuard } from './auth.guard.ts';
import type { AuthedRequest } from './auth.guard.ts';
import { ApiError, isUuid, parseGrantRole, parseLogin, parsePatchMe, parseRegister } from './validation.ts';

const need = (req: AuthedRequest) => req.auth!;
const uuidParam = (v: string, name: string) => { if (!isUuid(v)) throw new ApiError(400, 'validation_error', 'Request validation failed', { [name]: 'must be a UUID' }); return v; };

@Controller('api/v1/auth')
export class AuthController {
  constructor(@Inject(AuthService) private auth: AuthService, @Inject(UsersService) private users: UsersService) {}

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
    return { token: r.session.token, expiresAt: r.session.expiresAt, user: await this.users.me(r.userId) };
  }

  @Post('logout')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async logout(@Req() req: AuthedRequest) { await this.auth.logout(need(req)); }
}

@Controller('api/v1/users')
export class UsersController {
  constructor(@Inject(UsersService) private users: UsersService) {}

  @Get('me')
  @UseGuards(AuthGuard)
  me(@Req() req: AuthedRequest) { return this.users.me(need(req).actor.userId); }

  @Patch('me')
  @UseGuards(AuthGuard)
  patchMe(@Body() body: unknown, @Req() req: AuthedRequest) { return this.users.patchMe(need(req).actor.userId, parsePatchMe(body)); }

  @Get(':id')
  @UseGuards(OptionalAuthGuard)
  get(@Param('id') id: string, @Req() req: AuthedRequest) { return this.users.getUser(uuidParam(id, 'id'), req.auth?.actor ?? null); }

  @Post(':id/roles')
  @UseGuards(AuthGuard)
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
