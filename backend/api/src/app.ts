import 'reflect-metadata';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { NestFactory } from '@nestjs/core';
import { CONFIG, DB, configFromEnv } from './config.ts';
import type { ApiConfig } from './config.ts';
import { createPool } from './db.ts';
import type { Pool } from './db.ts';
import { AuthService } from './auth.service.ts';
import { UsersService } from './users.service.ts';
import { OrganisationsService } from './orgs.service.ts';
import { EmailVerificationService } from './email.service.ts';
import { MfaService } from './mfa.service.ts';
import { IdempotencyInterceptor } from './idempotency.ts';
import { GuardianService } from './guardian.service.ts';
import { AccountService } from './account.service.ts';
import { AdminService } from './admin.service.ts';
import { LIMITERS, LimiterFactory } from './limiters.ts';
import { AuthGuard, OptionalAuthGuard } from './auth.guard.ts';
import { AdminController, AuthController, GuardianController, OrganisationsController, UsersController } from './controllers.ts';
import { ApiError } from './validation.ts';
import { TournamentsService } from './tournaments.service.ts';
import { TournamentsController } from './controllers.ts';

/** One error shape for everything: { error: { code, message, fields? } }. Internal details are never returned. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    if (e instanceof ApiError) {
      const retry = (e as ApiError & { retryAfterSec?: number }).retryAfterSec;
      if (retry) res.setHeader('Retry-After', String(retry));
      return res.status(e.status).json({ error: { code: e.code, message: e.message, ...(e.fields ? { fields: e.fields } : {}) } });
    }
    if (e instanceof HttpException) {
      const s = e.getStatus();
      const code = s === 413 ? 'payload_too_large' : s === 404 ? 'not_found' : s === 400 ? 'bad_request' : 'http_error';
      return res.status(s).json({ error: { code, message: s === 413 ? 'Request body is too large.' : s === 400 ? 'Malformed request.' : e.message } });
    }
    // Errors raised by Express middleware (body-parser: too large, malformed JSON) carry a 4xx status but are not Nest exceptions.
    const status = (e as { status?: unknown; statusCode?: unknown })?.status ?? (e as { statusCode?: unknown })?.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      const code = status === 413 ? 'payload_too_large' : status === 400 ? 'bad_request' : 'http_error';
      return res.status(status).json({ error: { code, message: status === 413 ? 'Request body is too large.' : status === 400 ? 'Malformed request.' : 'Request rejected.' } });
    }
    console.error('unhandled error', e);
    return res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong.' } });
  }
}

export function buildModule(cfg: ApiConfig, pool: Pool) {
  @Module({
    controllers: [AuthController, UsersController, OrganisationsController, GuardianController, AdminController, TournamentsController],
    providers: [{ provide: CONFIG, useValue: cfg }, { provide: DB, useValue: pool }, EmailVerificationService, { provide: LIMITERS, useFactory: () => new LimiterFactory(cfg.redisUrl) },
      { provide: MfaService, useFactory: (l: LimiterFactory) => new MfaService(pool, cfg, l), inject: [LIMITERS] }, GuardianService, AccountService, AdminService, TournamentsService, AuthService, UsersService, OrganisationsService, AuthGuard, OptionalAuthGuard, IdempotencyInterceptor],
  })
  class AppModule {}
  return AppModule;
}

export async function createApp(cfg: ApiConfig = configFromEnv(), pool: Pool = createPool()) {
  const app = await NestFactory.create<NestExpressApplication>(buildModule(cfg, pool), { logger: ['error', 'warn'], bodyParser: false });
  app.useBodyParser('json', { limit: '16kb' });
  app.set('trust proxy', cfg.trustProxy);
  app.disable('x-powered-by');
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.useGlobalFilters(new AllExceptionsFilter());
  return { app, pool };
}
