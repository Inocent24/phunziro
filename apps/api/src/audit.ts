import { Pool, PoolClient } from 'pg';

/** Every money change (and most other changes) writes who, what, which record, and the before/after values. */
export async function audit(
  db: Pool | PoolClient, schoolId: string, userId: string | null, action: string, entity: string, entityId: string | null,
  before: unknown = null, after: unknown = null,
) {
  await db.query(
    'INSERT INTO audit_log(school_id, user_id, action, entity, entity_id, before, after) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [schoolId, userId, action, entity, entityId, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after)],
  );
}
