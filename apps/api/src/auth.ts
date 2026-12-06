import { NextFunction, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from './config';
import { pool } from './db';
import { nowMs } from './clock';
import { HttpError } from './util';

export type Role = 'owner' | 'head' | 'bursar' | 'teacher';
export type User = { id: string; school_id: string; campus_id: string | null; full_name: string; phone: string; role: Role };

declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

export const COOKIE = 'cs_token';
const COOKIE_OPTS = { httpOnly: true, sameSite: 'lax' as const, secure: config.cookieSecure, path: '/' };

// Compared against when the account does not exist, so a miss takes as long as a hit.
export const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

export function signToken(u: { id: string; role: string; token_version: number }): string {
  const iat = Math.floor(nowMs() / 1000);
  return jwt.sign({ sub: u.id, role: u.role, tv: u.token_version, iat, exp: iat + config.tokenTtlSec }, config.jwtSecret, { algorithm: 'HS256' });
}
export function setSessionCookie(res: Response, token: string) {
  res.cookie(COOKIE, token, { ...COOKIE_OPTS, maxAge: config.tokenTtlSec * 1000 });
}
export function clearSessionCookie(res: Response) {
  res.clearCookie(COOKIE, COOKIE_OPTS);
}

/** Verifies the cookie, checks the account is active and the token version matches. Re-issues the cookie when < 6h are left. */
export async function authenticate(req: Request, res: Response, next: NextFunction) {
  try {
    const token = req.cookies?.[COOKIE];
    if (!token) throw new HttpError(401, 'Not logged in');
    let p: { sub: string; role: string; tv: number; exp: number };
    try {
      p = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'], clockTimestamp: Math.floor(nowMs() / 1000) }) as any;
    } catch {
      throw new HttpError(401, 'Session expired');
    }
    const r = await pool.query(
      'SELECT id, school_id, campus_id, full_name, phone, role, is_active, token_version FROM users WHERE id = $1', [p.sub]);
    const u = r.rows[0];
    if (!u || !u.is_active) throw new HttpError(401, 'Account disabled');
    if (u.token_version !== p.tv || u.role !== p.role) throw new HttpError(401, 'Session expired');
    req.user = { id: u.id, school_id: u.school_id, campus_id: u.campus_id, full_name: u.full_name, phone: u.phone, role: u.role };
    if (p.exp - Math.floor(nowMs() / 1000) < config.tokenRenewBelowSec) {
      setSessionCookie(res, signToken({ id: u.id, role: u.role, token_version: u.token_version }));
    }
    next();
  } catch (e) {
    next(e);
  }
}

export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) =>
  next(req.user && roles.includes(req.user.role) ? undefined : new HttpError(403, 'You are not allowed to do this'));

/** Rejects the request when the school has switched the module off. */
export const requireModule = (module: 'fees' | 'attendance' | 'marks' | 'messages') =>
  async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const r = await pool.query('SELECT enabled FROM school_modules WHERE school_id=$1 AND module=$2', [req.user!.school_id, module]);
      if (!r.rows[0]?.enabled) throw new HttpError(403, `The ${module} module is switched off for this school`);
      next();
    } catch (e) {
      next(e);
    }
  };

/**
 * Campus scoping. Owner: all campuses, optionally narrowed by `requested`. Everyone else: only their own campus;
 * asking for another campus is refused. Returns the campus id to filter by, or null for "all campuses".
 */
export function campusScope(req: Request, requested?: string | null): string | null {
  const u = req.user!;
  if (u.role === 'owner') return requested || null;
  if (requested && requested !== u.campus_id) throw new HttpError(403, 'That campus is not yours');
  return u.campus_id;
}
export function assertCampus(req: Request, campusId: string) {
  const u = req.user!;
  if (u.role !== 'owner' && u.campus_id !== campusId) throw new HttpError(403, 'That campus is not yours');
}
