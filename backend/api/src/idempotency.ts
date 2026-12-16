import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, from, of, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import { createHash } from 'node:crypto';
import { DB } from './config.ts';
import type { Pool } from './db.ts';
import { ApiError } from './validation.ts';
import type { AuthedRequest } from './auth.guard.ts';

const KEY = /^[A-Za-z0-9_-]{8,64}$/;
const TTL = "interval '24 hours'";

/**
 * Optional `Idempotency-Key` header on create/grant calls. The same key with the same request replays the first response instead of
 * repeating the action; the same key with a different request is refused (422); two requests racing with one key run once (the loser gets 409).
 * Keys are per signed-in user and expire after 24 hours. Server errors and rate limits are not stored, so a retry can really retry.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(@Inject(DB) private pool: Pool) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = ctx.switchToHttp();
    const req = http.getRequest<AuthedRequest & { method: string; originalUrl: string; body: unknown }>();
    const res = http.getResponse<{ status(n: number): void; setHeader(k: string, v: string): void }>();
    const raw = req.headers['idempotency-key'];
    if (raw === undefined) return next.handle();
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (!KEY.test(key) || !req.auth) return throwError(() => new ApiError(400, 'validation_error', 'Request validation failed', { 'Idempotency-Key': 'must be 8-64 letters, digits, dashes or underscores' }));
    const userId = req.auth.actor.userId;
    const hash = createHash('sha256').update(`${req.method} ${req.originalUrl.split('?')[0]} ${JSON.stringify(req.body ?? null)}`).digest('hex');

    return from((async () => {
      await this.pool.query(`DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2 AND created_at < now() - ${TTL}`, [userId, key]);
      const ins = await this.pool.query(`INSERT INTO idempotency_keys(user_id, key, request_hash) VALUES ($1,$2,$3) ON CONFLICT (user_id, key) DO NOTHING RETURNING id`, [userId, key, hash]);
      if (ins.rowCount) return { id: ins.rows[0].id as string };
      const ex = (await this.pool.query('SELECT request_hash, status, response FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key])).rows[0];
      if (ex.request_hash !== hash) throw new ApiError(422, 'idempotency_key_reuse', 'This Idempotency-Key was already used for a different request.');
      if (ex.status === null) throw new ApiError(409, 'request_in_progress', 'A request with this Idempotency-Key is still being processed.');
      return { replay: ex as { status: number; response: unknown } };
    })()).pipe(mergeMap((s) => {
      if ('replay' in s && s.replay) { res.status(s.replay.status); res.setHeader('Idempotent-Replayed', 'true'); return of(s.replay.response); }
      const id = (s as { id: string }).id;
      const store = (status: number, body: unknown) => this.pool.query('UPDATE idempotency_keys SET status = $2, response = $3 WHERE id = $1', [id, status, JSON.stringify(body ?? null)]);
      const forget = () => this.pool.query('DELETE FROM idempotency_keys WHERE id = $1', [id]);
      return next.handle().pipe(
        mergeMap(async (body) => { await store((res as unknown as { statusCode: number }).statusCode ?? 200, body); return body; }),
        catchError((e) => from((async () => {
          if (e instanceof ApiError && e.status < 500 && e.status !== 429) await store(e.status, { error: { code: e.code, message: e.message, ...(e.fields ? { fields: e.fields } : {}) } });
          else await forget();
          throw e;
        })())),
      );
    }));
  }
}
