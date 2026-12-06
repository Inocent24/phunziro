import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { config } from '../config';
import { audit } from '../audit';
import { setSessionCookie, signToken } from '../auth';
import { HttpError } from '../util';
import { makeLoginLimiter, publicUser } from './auth';

const needDemo = (_req: unknown, _res: unknown, next: (e?: unknown) => void) =>
  next(config.demoMode ? undefined : new HttpError(404, 'Not found'));

/**
 * One-tap demo logins. Off unless DEMO_MODE=true. Only accounts flagged is_demo, in a school flagged is_demo, can be used, and the browser
 * never receives a phone number, password or hash.
 */
export function demoRoutes(opts: { rateLimit?: boolean }) {
  const r = Router();
  r.get('/demo/accounts', needDemo, async (_req, res) => {
    const rows = (await pool.query(
      `SELECT u.id, u.full_name AS name, u.role, c.name AS campus_name FROM users u JOIN schools sc ON sc.id=u.school_id LEFT JOIN campuses c ON c.id=u.campus_id
       WHERE u.is_demo AND u.is_active AND sc.is_demo ORDER BY c.name NULLS FIRST, CASE u.role WHEN 'owner' THEN 1 WHEN 'head' THEN 2 WHEN 'bursar' THEN 3 ELSE 4 END, u.full_name`)).rows;
    res.json({ accounts: rows });
  });
  r.post('/demo/login', needDemo, makeLoginLimiter(opts, 20), async (req, res) => {
    const b = z.object({ userId: z.string().uuid() }).parse(req.body);
    const u = (await pool.query('SELECT u.* FROM users u JOIN schools sc ON sc.id=u.school_id WHERE u.id=$1 AND sc.is_demo', [b.userId])).rows[0];
    if (!u || !u.is_demo || !u.is_active) throw new HttpError(403, 'That is not a demo account');
    await audit(pool, u.school_id, u.id, 'demo login', 'user', u.id);
    setSessionCookie(res, signToken(u));
    res.json({ user: publicUser(u) });
  });
  return r;
}
