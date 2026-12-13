import { createHash } from 'node:crypto';
import type { Client, Pool } from './db.ts';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Writes to the append-only, hash-chained audit_events table. Personal data (email, IP) is stored only as a hash. */
export async function audit(db: Pool | Client, e: { actorId: string | null; action: string; entityType: string; entityId?: string | null; details?: Record<string, unknown> }) {
  await db.query('INSERT INTO audit_events(actor_id, action, entity_type, entity_id, details) VALUES ($1,$2,$3,$4,$5)',
    [e.actorId, e.action, e.entityType, e.entityId ?? null, JSON.stringify(e.details ?? {})]);
}
