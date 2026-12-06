import { z } from 'zod';
import { PoolClient } from 'pg';
import { pool } from './db';
import { config } from './config';

export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const uuid = z.string().uuid();
export const emptyToUndef = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
export const optText = (max = 500) => z.preprocess(emptyToUndef, z.string().trim().max(max).optional());
/** One money schema everywhere: whole kwacha, integer only, 0 (or 1) .. 100,000,000. */
export const money = (min: 0 | 1) => z.number().int('Amounts must be whole kwacha').min(min).max(config.maxMoney);
export const password = z.string().min(8, 'Password must be at least 8 characters')
  .refine((s) => Buffer.byteLength(s, 'utf8') <= 72, 'Password is too long (max 72 bytes)');

export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  let broken: Error | undefined;
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch (re) { broken = re as Error; }
    throw e;
  } finally {
    c.release(broken);
  }
}
