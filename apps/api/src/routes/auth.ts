import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from '../db';
import { config } from '../config';
import { nowMs } from '../clock';
import { audit } from '../audit';
import jwt from 'jsonwebtoken';
import { clearSessionCookie, COOKIE, DUMMY_HASH, setSessionCookie, signToken } from '../auth';
import { normMalawiPhone } from '../phone';
import { HttpError, normPhone } from '../util';
import { password } from '../http';

/** Counts a wrong password. Returns true when this failure locked the account. */
async function registerFailure(id: string): Promise<boolean> {
  const r = await pool.query(
    `UPDATE users SET
       failed_login_count = CASE WHEN failed_login_count + 1 >= $2 THEN 0 ELSE failed_login_count + 1 END,
       locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN $3::timestamptz ELSE locked_until END
     WHERE id = $1 RETURNING (failed_login_count = 0) AS locked`,
    [id, config.maxFailedLogins, new Date(nowMs() + config.lockMinutes * 60000)]);
  return !!r.rows[0]?.locked;
}

export const publicUser = (u: any) => ({ id: u.id, full_name: u.full_name, phone: u.phone, role: u.role, campus_id: u.campus_id });

const limiterBase = (opts: { rateLimit?: boolean }) => ({
  windowMs: 15 * 60 * 1000, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true,
  skip: () => (opts.rateLimit === undefined ? config.disableRateLimit : !opts.rateLimit),
  message: { error: 'Too many login attempts. Try again in 15 minutes.' },
});
/** Per-IP ceiling (loose, so a whole school behind one address is not blocked by one person). */
export const makeLoginLimiter = (opts: { rateLimit?: boolean }, limit = 100) => rateLimit({ ...limiterBase(opts), limit });
/** Tighter limit per phone number AND IP: someone guessing one account is slowed down without blocking the others. */
export const makePhoneLimiter = (opts: { rateLimit?: boolean }) => rateLimit({
  ...limiterBase(opts), limit: 20,
  keyGenerator: (req) => `${req.ip}|${normMalawiPhone(String(req.body?.phone ?? '')) ?? normPhone(String(req.body?.phone ?? '')) ?? String(req.body?.phone ?? '').trim().slice(0, 40)}`,
});

export function publicAuthRoutes(opts: { rateLimit?: boolean }) {
  const r = Router();
  r.post('/auth/login', makeLoginLimiter(opts), makePhoneLimiter(opts), async (req, res) => {
    const b = z.object({ phone: z.string().trim().min(1).max(40), password: z.string().min(1).max(500) }).parse(req.body);
    const keys = [normMalawiPhone(b.phone), normPhone(b.phone)].filter((x): x is string => !!x);
    const u = (await pool.query('SELECT * FROM users WHERE phone = ANY($1::text[])', [keys])).rows[0];
    // always run bcrypt so a missing account costs the same as a wrong password
    const match = await bcrypt.compare(b.password, u ? u.password_hash : DUMMY_HASH);
    const locked = u?.locked_until && new Date(u.locked_until).getTime() > nowMs();
    if (!u || !match || !u.is_active || locked) {
      if (u) {
        const reason = locked ? 'locked' : !match ? 'wrong password' : 'account disabled';
        const nowLocked = !locked && (await registerFailure(u.id));
        await audit(pool, u.school_id, u.id, 'auth.login_failed', 'user', u.id, null, { ip: req.ip, reason });
        if (nowLocked) await audit(pool, u.school_id, u.id, 'auth.locked', 'user', u.id, null, { ip: req.ip, minutes: config.lockMinutes });
      }
      throw new HttpError(401, 'Wrong phone number or password');
    }
    await pool.query('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1', [u.id]);
    await audit(pool, u.school_id, u.id, 'auth.login', 'user', u.id, null, { ip: req.ip });
    setSessionCookie(res, signToken(u));
    res.json({ user: publicUser(u) });
  });
  // Ends the session on the server too: the token version moves on, so a copied cookie stops working (on all of this user's devices).
  // Demo accounts are shared by many people, so signing out of one only clears this browser's cookie.
  r.post('/auth/logout', async (req, res) => {
    const token = req.cookies?.[COOKIE];
    if (token) {
      try {
        const p = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'], clockTimestamp: Math.floor(nowMs() / 1000) }) as any;
        const r2 = await pool.query('UPDATE users SET token_version = token_version + 1 WHERE id=$1 AND token_version=$2 AND NOT is_demo RETURNING school_id', [p.sub, p.tv]);
        if (r2.rows[0]) await audit(pool, r2.rows[0].school_id, p.sub, 'auth.logout', 'user', p.sub);
      } catch { /* expired or invalid cookie: nothing to end */ }
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });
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
