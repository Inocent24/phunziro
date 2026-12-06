import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from '../db';
import { config } from '../config';
import { nowMs } from '../clock';
import { audit } from '../audit';
import { clearSessionCookie, DUMMY_HASH, setSessionCookie, signToken } from '../auth';
import { normMalawiPhone } from '../phone';
import { HttpError, normPhone } from '../util';
import { password } from '../http';

async function registerFailure(id: string) {
  await pool.query(
    `UPDATE users SET
       failed_login_count = CASE WHEN failed_login_count + 1 >= $2 THEN 0 ELSE failed_login_count + 1 END,
       locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN $3::timestamptz ELSE locked_until END
     WHERE id = $1`,
    [id, config.maxFailedLogins, new Date(nowMs() + config.lockMinutes * 60000)]);
}

export const publicUser = (u: any) => ({ id: u.id, full_name: u.full_name, phone: u.phone, role: u.role, campus_id: u.campus_id });

/** Public routes: login and logout. */
export const makeLoginLimiter = (opts: { rateLimit?: boolean }) => rateLimit({
  windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true,
  skip: () => (opts.rateLimit === undefined ? config.disableRateLimit : !opts.rateLimit),
  message: { error: 'Too many login attempts. Try again in 15 minutes.' },
});

export function publicAuthRoutes(opts: { rateLimit?: boolean }) {
  const r = Router();
  const loginLimiter = makeLoginLimiter(opts);
  r.post('/auth/login', loginLimiter, async (req, res) => {
    const b = z.object({ phone: z.string().trim().min(1).max(40), password: z.string().min(1).max(500) }).parse(req.body);
    const keys = [normMalawiPhone(b.phone), normPhone(b.phone)].filter((x): x is string => !!x);
    const u = (await pool.query('SELECT * FROM users WHERE phone = ANY($1::text[])', [keys])).rows[0];
    // always run bcrypt so a missing account costs the same as a wrong password
    const match = await bcrypt.compare(b.password, u ? u.password_hash : DUMMY_HASH);
    const locked = u?.locked_until && new Date(u.locked_until).getTime() > nowMs();
    if (!u || !match || !u.is_active || locked) {
      if (u && !locked) await registerFailure(u.id);
      throw new HttpError(401, 'Wrong phone number or password');
    }
    await pool.query('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1', [u.id]);
    setSessionCookie(res, signToken(u));
    res.json({ user: publicUser(u) });
  });
  r.post('/auth/logout', (_req, res) => { clearSessionCookie(res); res.json({ ok: true }); });
  return r;
}

/** Routes that need a session. */
export function sessionRoutes() {
  const r = Router();
  r.get('/auth/me', async (req, res) => {
    const u = req.user!;
    const school = (await pool.query('SELECT id, name, motto, level, receipt_prefix, term_label, class_label, hold_reports_until_fees_cleared FROM schools WHERE id=$1', [u.school_id])).rows[0];
    const mods = (await pool.query('SELECT module, enabled FROM school_modules WHERE school_id=$1', [u.school_id])).rows;
    const modules: Record<string, boolean> = { fees: false, attendance: false, marks: false, messages: false };
    for (const m of mods) modules[m.module] = m.enabled;
    const term = (await pool.query(
      `SELECT t.id, t.number, t.start_date, t.end_date, y.name AS year_name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id
       WHERE t.school_id=$1 AND t.is_current`, [u.school_id])).rows[0] ?? null;
    res.json({ user: u, school, modules, current_term: term });
  });
  r.post('/account/password', async (req, res) => {
    const b = z.object({ current_password: z.string().min(1).max(500), new_password: password }).parse(req.body);
    const u = (await pool.query('SELECT * FROM users WHERE id=$1', [req.user!.id])).rows[0];
    if (!(await bcrypt.compare(b.current_password, u.password_hash))) throw new HttpError(400, 'Current password is wrong');
    const upd = (await pool.query(
      'UPDATE users SET password_hash=$2, token_version = token_version + 1 WHERE id=$1 RETURNING id, role, token_version',
      [u.id, await bcrypt.hash(b.new_password, 10)])).rows[0];
    await audit(pool, u.school_id, u.id, 'account.password_change', 'user', u.id);
    setSessionCookie(res, signToken(upd));
    res.json({ ok: true });
  });
  return r;
}
