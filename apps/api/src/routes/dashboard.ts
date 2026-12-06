import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { campusScope, requireRole } from '../auth';
import { emptyToUndef, uuid } from '../http';
import { todayStr } from '../util';
import { now } from '../clock';
import { config } from '../config';
import { attendanceCounts, buildSheet } from '../results';
import { round1 } from '../grading';

const LOW_ATTENDANCE = 90;
const REGISTER_DEADLINE_HOUR = 10;

/** The Home page for head and owner: today, fees this term, results, and alerts. The owner sees every campus (and can narrow to one); the head sees their own. */
export function dashboardRoutes() {
  const r = Router();
  r.get('/dashboard', requireRole('owner', 'head'), async (req, res) => {
    const q = z.object({ campus_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const sid = req.user!.school_id;
    const scope = campusScope(req, q.campus_id ?? null);
    const today = todayStr();
    const mods = new Set((await pool.query('SELECT module FROM school_modules WHERE school_id=$1 AND enabled', [sid])).rows.map((x) => x.module as string));
    const term = (await pool.query('SELECT t.id, t.number, t.start_date, t.end_date, y.name AS year_name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id WHERE t.school_id=$1 AND t.is_current', [sid])).rows[0] ?? null;
    const campuses = (await pool.query(
      `SELECT c.id, c.name, (SELECT COUNT(*)::int FROM pupils p WHERE p.campus_id=c.id AND p.status='active') AS pupils FROM campuses c
       WHERE c.school_id=$1 AND c.is_active AND ($2::uuid IS NULL OR c.id=$2) ORDER BY c.name`, [sid, scope])).rows;
    const per = new Map<string, any>(campuses.map((c) => [c.id, { id: c.id, name: c.name, pupils: c.pupils }]));
    const out: any = { today, term, campuses: [], campus_scope: scope, modules: Object.fromEntries(['fees', 'attendance', 'marks', 'messages'].map((m) => [m, mods.has(m)])) };
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    const schoolDay = dow >= 1 && dow <= 5;
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, hour: '2-digit', hourCycle: 'h23' }).format(now()));
    const alerts: any[] = [];

    // ---- today ----
    if (mods.has('attendance')) {
      const streams = (await pool.query(
        `SELECT s.id, s.name, s.campus_id, c.name AS class_name, cp.name AS campus_name,
           (SELECT COUNT(*)::int FROM pupils p WHERE p.stream_id=s.id AND p.status='active') AS total,
           (SELECT COUNT(*)::int FROM attendance a WHERE a.stream_id=s.id AND a.date=$2) AS registered,
           (SELECT COUNT(*)::int FROM attendance a WHERE a.stream_id=s.id AND a.date=$2 AND a.status IN ('present','late')) AS here,
           (SELECT COUNT(*)::int FROM attendance a WHERE a.stream_id=s.id AND a.date=$2 AND a.status='absent') AS absent
         FROM streams s JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=s.campus_id
         WHERE s.school_id=$1 AND ($3::uuid IS NULL OR s.campus_id=$3) ORDER BY cp.name, c.sort_order, s.name`, [sid, today, scope])).rows.filter((s) => s.total > 0);
      const missing = streams.filter((s) => s.registered === 0);
      const sum = (xs: any[], k: string) => xs.reduce((n, x) => n + x[k], 0);
      const pct = (xs: any[]) => { const reg = sum(xs, 'registered'); return reg ? round1((sum(xs, 'here') / reg) * 100) : null; };
      out.today_section = {
        school_day: schoolDay, attendance_percent: pct(streams), marked: sum(streams, 'registered'), absent: sum(streams, 'absent'),
        registers_missing: missing.map((s) => ({ stream_id: s.id, name: `${s.class_name} ${s.name}`, campus_name: s.campus_name })), streams_total: streams.length,
      };
      for (const [id, c] of per) {
        const mine = streams.filter((s) => s.campus_id === id);
        c.attendance = { percent: pct(mine), absent: sum(mine, 'absent'), missing: mine.filter((s) => s.registered === 0).length, streams: mine.length };
      }
      if (schoolDay && hour >= REGISTER_DEADLINE_HOUR && missing.length) {
        alerts.push({ kind: 'registers', severity: 'warn', title: `${missing.length} ${missing.length === 1 ? 'register' : 'registers'} not taken by ${REGISTER_DEADLINE_HOUR}:00`,
          items: missing.slice(0, 8).map((s) => `${s.class_name} ${s.name}${campuses.length > 1 ? ` (${s.campus_name})` : ''}`), link: '/attendance?tab=absent' });
      }
      if (term) {
        const pupils = (await pool.query(
          `SELECT p.id, p.first_name, p.last_name, c.name AS class_name, s.name AS stream_name, cp.name AS campus_name FROM pupils p JOIN streams s ON s.id=p.stream_id
           JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=p.campus_id WHERE p.school_id=$1 AND p.status='active' AND ($2::uuid IS NULL OR p.campus_id=$2)`, [sid, scope])).rows;
        const end = term.end_date < today ? term.end_date : today;
        const counts = await attendanceCounts(pool, pupils.map((p) => p.id), term.start_date, end);
        const low = pupils.map((p) => ({ p, c: counts.get(p.id) })).filter((x) => x.c && x.c.percent !== null && x.c.percent < LOW_ATTENDANCE && x.c.present + x.c.late + x.c.absent + x.c.excused >= 5)
          .sort((a, b) => a.c!.percent! - b.c!.percent!);
        if (low.length) {
          alerts.push({ kind: 'low_attendance', severity: 'warn', title: `${low.length} ${low.length === 1 ? 'pupil' : 'pupils'} below ${LOW_ATTENDANCE}% attendance this term`,
            items: low.slice(0, 5).map((x) => `${x.p.first_name} ${x.p.last_name}, ${x.p.class_name} ${x.p.stream_name} (${x.c!.percent}%)`), link: '/attendance?tab=pattern' });
        }
      }
    }

    // ---- fees this term ----
    if (mods.has('fees') && term) {
      const bills = (await pool.query(
        `SELECT p.campus_id, COALESCE(SUM(bl.amount),0)::bigint AS billed FROM bills b JOIN bill_lines bl ON bl.bill_id=b.id AND bl.kind <> 'arrears' JOIN pupils p ON p.id=b.pupil_id
         WHERE b.school_id=$1 AND b.term_id=$2 AND ($3::uuid IS NULL OR p.campus_id=$3) GROUP BY p.campus_id`, [sid, term.id, scope])).rows;
      const pays = (await pool.query(
        `SELECT campus_id, COALESCE(SUM(amount) FILTER (WHERE term_id=$2),0)::bigint AS collected, COALESCE(SUM(amount) FILTER (WHERE paid_on=$3),0)::bigint AS today
         FROM payments WHERE school_id=$1 AND voided_at IS NULL AND ($4::uuid IS NULL OR campus_id=$4) GROUP BY campus_id`, [sid, term.id, today, scope])).rows;
      const owed = (await pool.query(
        `SELECT p.campus_id, COALESCE(SUM(b.charges - b.paid) FILTER (WHERE b.charges - b.paid > 0),0)::bigint AS owed FROM pupils p JOIN pupil_balances b ON b.pupil_id=p.id
         WHERE p.school_id=$1 AND p.status='active' AND ($2::uuid IS NULL OR p.campus_id=$2) GROUP BY p.campus_id`, [sid, scope])).rows;
      const byMethod = (await pool.query(
        `SELECT method, SUM(amount)::bigint AS total, COUNT(*)::int AS count FROM payments WHERE school_id=$1 AND voided_at IS NULL AND term_id=$2 AND ($3::uuid IS NULL OR campus_id=$3)
         GROUP BY method ORDER BY SUM(amount) DESC`, [sid, term.id, scope])).rows;
      const get = (rows: any[], id: string, k: string) => Number(rows.find((x) => x.campus_id === id)?.[k] ?? 0);
      let billed = 0, collected = 0, owedT = 0, todayT = 0;
      for (const [id, c] of per) {
        c.fees = { billed: get(bills, id, 'billed'), collected: get(pays, id, 'collected'), owed: get(owed, id, 'owed'), collected_today: get(pays, id, 'today') };
        billed += c.fees.billed; collected += c.fees.collected; owedT += c.fees.owed; todayT += c.fees.collected_today;
      }
      out.fees_section = { billed, collected, owed: owedT, collected_today: todayT, by_method: byMethod };
      const rose = (await pool.query(
        `SELECT p.id, p.first_name, p.last_name, c.name AS class_name, s.name AS stream_name, (b.charges - b.paid) AS balance, prev.arrears
         FROM pupils p JOIN pupil_balances b ON b.pupil_id=p.id JOIN streams s ON s.id=p.stream_id JOIN classes c ON c.id=s.class_id
         CROSS JOIN LATERAL (SELECT COALESCE((SELECT SUM(bl.amount) FROM bills bb JOIN terms t ON t.id=bb.term_id JOIN bill_lines bl ON bl.bill_id=bb.id WHERE bb.pupil_id=p.id AND bl.kind <> 'arrears' AND t.start_date < $3),0)
           - COALESCE((SELECT SUM(pay.amount) FROM payments pay JOIN terms t ON t.id=pay.term_id WHERE pay.pupil_id=p.id AND pay.voided_at IS NULL AND t.start_date < $3),0) AS arrears) prev
         WHERE p.school_id=$1 AND p.status='active' AND ($2::uuid IS NULL OR p.campus_id=$2) AND prev.arrears > 0 AND b.charges - b.paid > prev.arrears
         ORDER BY (b.charges - b.paid) - prev.arrears DESC`, [sid, scope, term.start_date])).rows;
      if (rose.length) {
        alerts.push({ kind: 'balance_rose', severity: 'owed', title: `${rose.length} ${rose.length === 1 ? 'family owes' : 'families owe'} more than at the start of the term`,
          items: rose.slice(0, 5).map((x) => `${x.first_name} ${x.last_name}, ${x.class_name} ${x.stream_name}`), link: '/fees?tab=defaulters' });
      }
    }

    // ---- results: the latest term that has marks ----
    if (mods.has('marks')) {
      const rt = (await pool.query(
        `SELECT t.id, t.number, y.name AS year_name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id
         WHERE t.school_id=$1 AND t.start_date <= $2 AND EXISTS (SELECT 1 FROM assessments a JOIN marks m ON m.assessment_id=a.id WHERE a.term_id=t.id) ORDER BY t.start_date DESC LIMIT 1`, [sid, today])).rows[0];
      if (rt) {
        const streams = (await pool.query(
          `SELECT s.id, s.name, s.campus_id, c.name AS class_name, cp.name AS campus_name FROM streams s JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=s.campus_id
           WHERE s.school_id=$1 AND ($2::uuid IS NULL OR s.campus_id=$2) ORDER BY cp.name, c.sort_order, s.name`, [sid, scope])).rows;
        const rows: any[] = [];
        for (const s of streams) {
          const sh = await buildSheet(pool, sid, s.id, rt.id);
          if (sh.class_mean === null) continue;
          rows.push({ stream_id: s.id, name: `${s.class_name} ${s.name}`, campus_id: s.campus_id, campus_name: s.campus_name, mean: sh.class_mean, change: sh.class_change });
        }
        const drops = rows.filter((x) => x.change !== null && x.change < 0).sort((a, b) => a.change - b.change);
        out.results_section = { term: rt, streams: rows, biggest_drop: drops[0] ?? null };
        for (const [id, c] of per) {
          const m = rows.filter((x) => x.campus_id === id).map((x) => x.mean);
          c.results = { mean: m.length ? round1(m.reduce((a, b) => a + b, 0) / m.length) : null };
        }
      }
    }

    // ---- failed messages ----
    if (mods.has('messages')) {
      const failed = Number((await pool.query(
        `SELECT COUNT(*)::int AS n FROM messages WHERE school_id=$1 AND status IN ('failed','skipped') AND created_at > $3::timestamptz - interval '14 days' AND ($2::uuid IS NULL OR campus_id=$2)`, [sid, scope, now()])).rows[0].n);
      out.messages_section = { failed };
      if (failed) alerts.push({ kind: 'messages', severity: 'owed', title: `${failed} ${failed === 1 ? 'message' : 'messages'} failed or not sent in the last 14 days`, items: [], link: '/messages?tab=outbox&status=failed' });
    }
    out.campuses = [...per.values()];
    out.alerts = alerts;
    res.json(out);
  });
  return r;
}
