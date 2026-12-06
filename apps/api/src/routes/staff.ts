import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { requireRole } from '../auth';
import { malawiPhone } from '../phone';
import { HttpError } from '../util';
import { password, uuid } from '../http';

const COLS = 'id, school_id, campus_id, full_name, phone, role, is_active, created_at';
const body = z.object({
  full_name: z.string().trim().min(2).max(120),
  phone: malawiPhone,
  role: z.enum(['owner', 'head', 'bursar', 'teacher']),
  campus_id: z.string().uuid().nullable().optional(),
});

async function checkCampus(schoolId: string, role: string, campusId: string | null | undefined) {
  if (role === 'owner') return null;
  if (!campusId) throw new HttpError(400, 'Choose a campus for this person');
  const ok = (await pool.query('SELECT 1 FROM campuses WHERE id=$1 AND school_id=$2', [campusId, schoolId])).rowCount;
  if (!ok) throw new HttpError(400, 'Campus not found');
  return campusId;
}
const dup = async <T>(fn: () => Promise<T>) => {
  try { return await fn(); } catch (e: any) {
    if (e?.code === '23505') throw new HttpError(409, 'That phone number is already used by another account');
    throw e;
  }
};

/** Staff accounts: owner only. */
export function staffRoutes() {
  const r = Router();
  r.use('/staff', requireRole('owner'));
  r.get('/staff', async (req, res) => {
    const rows = (await pool.query(
      `SELECT u.${COLS.split(', ').join(', u.')}, c.name AS campus_name FROM users u LEFT JOIN campuses c ON c.id=u.campus_id
       WHERE u.school_id=$1 ORDER BY u.is_active DESC, u.role, u.full_name`, [req.user!.school_id])).rows;
    res.json({ staff: rows });
  });
  r.post('/staff', async (req, res) => {
    const b = body.extend({ password }).parse(req.body);
    const campus = await checkCampus(req.user!.school_id, b.role, b.campus_id);
    const row = (await dup(() => pool.query(
      `INSERT INTO users(school_id, campus_id, full_name, phone, password_hash, role) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${COLS}`,
      [req.user!.school_id, campus, b.full_name, b.phone, bcrypt.hashSync(b.password, 10), b.role]))).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'staff.create', 'user', row.id, null, { full_name: b.full_name, role: b.role, campus_id: campus });
    res.status(201).json({ staff: row });
  });
  r.patch('/staff/:id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = body.partial().extend({ is_active: z.boolean().optional() }).parse(req.body);
    const cur = (await pool.query(`SELECT ${COLS} FROM users WHERE id=$1 AND school_id=$2`, [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Staff member not found');
    const m = { ...cur, ...b };
    if (id === req.user!.id && (m.is_active === false || m.role !== 'owner')) throw new HttpError(400, "You can't deactivate or demote your own account");
    const campus = await checkCampus(req.user!.school_id, m.role, m.campus_id);
    const roleChanged = m.role !== cur.role;
    const row = (await dup(() => pool.query(
      `UPDATE users SET full_name=$2, phone=$3, role=$4, campus_id=$5, is_active=$6,
         token_version = token_version + CASE WHEN $7 OR NOT $6 THEN 1 ELSE 0 END WHERE id=$1 RETURNING ${COLS}`,
      [id, m.full_name, m.phone, m.role, campus, m.is_active, roleChanged]))).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'staff.update', 'user', id, cur, row);
    res.json({ staff: row });
  });
  r.post('/staff/:id/password', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ new_password: password }).parse(req.body);
    const u = (await pool.query('SELECT id FROM users WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!u) throw new HttpError(404, 'Staff member not found');
    await pool.query(
      'UPDATE users SET password_hash=$2, token_version = token_version + 1, failed_login_count = 0, locked_until = NULL WHERE id=$1',
      [id, await bcrypt.hash(b.new_password, 10)]);
    await audit(pool, req.user!.school_id, req.user!.id, 'staff.reset_password', 'user', id);
    res.json({ ok: true });
  });
  return r;
}
