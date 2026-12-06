import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { campusScope, requireRole } from '../auth';
import { HttpError, todayStr } from '../util';
import { emptyToUndef, tx, uuid } from '../http';

const admins = requireRole('owner', 'head');

async function pickCampus(req: any, given?: string) {
  const campus = campusScope(req, given ?? null);
  if (!campus) throw new HttpError(400, 'Choose a campus to promote');
  return campus as string;
}
async function pickYear(schoolId: string, given?: string) {
  const y = given
    ? (await pool.query('SELECT id, name FROM academic_years WHERE id=$1 AND school_id=$2', [given, schoolId])).rows[0]
    : (await pool.query('SELECT y.id, y.name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id WHERE t.school_id=$1 AND t.is_current', [schoolId])).rows[0];
  if (!y) throw new HttpError(404, 'Academic year not found');
  return y as { id: string; name: string };
}

/** Year-end promotion: each stream moves to the next class's stream of the same name; the last class graduates. Nothing is deleted. */
export function promotionRoutes() {
  const r = Router();

  r.get('/promotion/preview', admins, async (req, res) => {
    const q = z.object({ campus_id: z.preprocess(emptyToUndef, uuid.optional()), academic_year_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const campus = await pickCampus(req, q.campus_id);
    const year = await pickYear(req.user!.school_id, q.academic_year_id);
    const streams = (await pool.query(
      `SELECT s.id, s.name, s.class_id, c.name AS class_name, c.sort_order, c.level FROM streams s JOIN classes c ON c.id=s.class_id
       WHERE s.school_id=$1 AND s.campus_id=$2 ORDER BY c.level, c.sort_order, s.name`, [req.user!.school_id, campus])).rows;
    const pupils = (await pool.query(
      `SELECT id, stream_id, admission_no, first_name, last_name FROM pupils WHERE campus_id=$1 AND status='active' ORDER BY last_name, first_name`, [campus])).rows;
    // The next class is the next sort order within the same level; the last class of a level is the highest sort order in that level.
    // The classes are whatever the school defined (Form 1-4, Form 1-6, Standard 1-6, ...). Classes with no streams here are skipped over.
    const classRows = (await pool.query('SELECT sort_order, level FROM classes WHERE school_id=$1', [req.user!.school_id])).rows;
    const plan = streams.map((s) => {
      const above = classRows.filter((k) => k.level === s.level && k.sort_order > s.sort_order).map((k) => k.sort_order as number);
      const nextOrder = above.length ? Math.min(...above) : undefined;
      const target = nextOrder === undefined ? null : streams.find((t) => t.level === s.level && t.sort_order === nextOrder && t.name === s.name) ?? null;
      return {
        from_stream_id: s.id, class_name: s.class_name, stream_name: s.name,
        is_final: nextOrder === undefined, to_stream_id: target?.id ?? null,
        pupils: pupils.filter((p) => p.stream_id === s.id).map((p) => ({ id: p.id, name: `${p.first_name} ${p.last_name}`, admission_no: p.admission_no })),
      };
    });
    const done = (await pool.query('SELECT run_at FROM promotion_runs WHERE campus_id=$1 AND academic_year_id=$2', [campus, year.id])).rows[0] ?? null;
    res.json({ campus_id: campus, year, already_run: done?.run_at ?? null, plan, targets: streams.map((s) => ({ id: s.id, label: `${s.class_name} ${s.name}` })) });
  });

  r.post('/promotion/confirm', admins, async (req, res) => {
    const b = z.object({
      campus_id: z.preprocess(emptyToUndef, uuid.optional()), academic_year_id: z.preprocess(emptyToUndef, uuid.optional()),
      mappings: z.array(z.object({ from_stream_id: uuid, to_stream_id: uuid.nullable() })).min(1).max(200),
      excluded_pupil_ids: z.array(uuid).max(2000).default([]),
    }).parse(req.body);
    const sid = req.user!.school_id;
    const campus = await pickCampus(req, b.campus_id);
    const year = await pickYear(sid, b.academic_year_id);
    const froms = b.mappings.map((m) => m.from_stream_id);
    if (new Set(froms).size !== froms.length) throw new HttpError(400, 'A class is listed twice');
    const all = [...new Set([...froms, ...b.mappings.map((m) => m.to_stream_id).filter((x): x is string => !!x)])];
    const found = (await pool.query('SELECT id FROM streams WHERE id = ANY($1::uuid[]) AND school_id=$2 AND campus_id=$3', [all, sid, campus])).rows.length;
    if (found !== all.length) throw new HttpError(400, 'Every class must belong to this campus');
    if (b.mappings.some((m) => m.to_stream_id === m.from_stream_id)) throw new HttpError(400, 'A class cannot be promoted into itself. Exclude the pupils instead.');
    const today = todayStr();
    const out = await tx(async (c) => {
      try {
        await c.query('INSERT INTO promotion_runs(school_id, campus_id, academic_year_id, run_by) VALUES ($1,$2,$3,$4)', [sid, campus, year.id, req.user!.id]);
      } catch (e: any) {
        if (e?.code === '23505') throw new HttpError(409, `This campus was already promoted for ${year.name}`);
        throw e;
      }
      await c.query(`SELECT set_config('app.today', $1, true)`, [today]);
      // snapshot who is in each stream first, so nobody is moved twice
      const pupils = (await c.query(
        `SELECT id, stream_id FROM pupils WHERE stream_id = ANY($1::uuid[]) AND status='active' AND NOT (id = ANY($2::uuid[])) ORDER BY id FOR UPDATE`, [froms, b.excluded_pupil_ids])).rows;
      const target = new Map(b.mappings.map((m) => [m.from_stream_id, m.to_stream_id]));
      const moves: { pupil_id: string; from: string; to: string | null }[] = [];
      let moved = 0, graduated = 0;
      for (const p of pupils) {
        const to = target.get(p.stream_id) ?? null;
        if (to) { await c.query('UPDATE pupils SET stream_id=$2 WHERE id=$1', [p.id, to]); moved++; }
        else { await c.query(`UPDATE pupils SET status='graduated', left_on=$2 WHERE id=$1`, [p.id, today]); graduated++; }
        moves.push({ pupil_id: p.id, from: p.stream_id, to });
      }
      const summary = { moved, graduated, stayed: b.excluded_pupil_ids.length, mappings: b.mappings };
      await c.query('UPDATE promotion_runs SET summary=$2 WHERE campus_id=$1 AND academic_year_id=$3', [campus, JSON.stringify(summary), year.id]);
      await audit(c, sid, req.user!.id, 'promotion.run', 'academic_year', year.id, null, { campus_id: campus, ...summary, excluded_pupil_ids: b.excluded_pupil_ids, moves });
      return summary;
    });
    res.json(out);
  });
  return r;
}
