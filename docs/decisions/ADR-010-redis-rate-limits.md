# ADR-010 Shared rate limits (Redis)
- **Decision:** login, registration, guardian-resend and 2FA-failure limits use a Redis sliding window (`backend/api/src/limiters.ts`), shared by all API servers. Set `ARENA_REDIS_URL`.
- **Fallback:** if Redis is unset or down, each server limits on its own (logged once). Availability over strictness.
- **Known gap:** email-verification resend (`email.service.ts`) still uses the in-memory limiter.
- **Status:** author-tested only (limiters.itest.ts).
