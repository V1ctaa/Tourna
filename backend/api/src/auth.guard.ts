import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { AuthService } from './auth.service.ts';
import type { AuthContext } from './auth.service.ts';
import { ApiError } from './validation.ts';

export type AuthedRequest = { headers: Record<string, string | string[] | undefined>; auth?: AuthContext | null; ip?: string };

function bearer(req: AuthedRequest): string | null {
  const h = req.headers['authorization'];
  if (typeof h !== 'string') return null;
  const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(h);
  if (!m) throw new ApiError(401, 'unauthenticated', 'Invalid authorization header.');
  return m[1];
}

/** Requires a valid session. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(AuthService) private auth: AuthService) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = bearer(req);
    const a = token ? await this.auth.authenticate(token) : null;
    if (!a) throw new ApiError(401, 'unauthenticated', 'Sign in required.');
    req.auth = a; return true;
  }
}

/** Allows anonymous access but still rejects a token that is present and invalid. */
@Injectable()
export class OptionalAuthGuard implements CanActivate {
  constructor(@Inject(AuthService) private auth: AuthService) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = bearer(req);
    if (!token) { req.auth = null; return true; }
    const a = await this.auth.authenticate(token);
    if (!a) throw new ApiError(401, 'unauthenticated', 'Session is invalid or expired.');
    req.auth = a; return true;
  }
}
