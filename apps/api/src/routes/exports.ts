import { Request, Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { campusScope, requireRole, Role } from '../auth';
import { HttpError, todayStr } from '../util';
import { dateStr, emptyToUndef, uuid } from '../http';
import { toCsv } from '../csv';
import { makeZip } from '../zip';
import { buildSheet } from '../results';
import { now } from '../clock';

type Table = { headers: string[]; rows: unknown[][] };
type Params = { scope: string | null; from?: string; to?: string; termId?: string };
type Dataset = { key: string; label: string; roles: Role[]; module: 'fees' | 'attendance' | 'marks' | null; params: ('range' | 'term')[]; build: (sid: string, p: Params) => Promise<Table> };

const DATASETS: Dataset[] = [
  { key: 'pupils', label: 'Pupils and guardians', roles: ['owner', 'head'], module: null, params: [], build: pupilsTable },
  { key: 'bills', label: 'Bills', roles: ['owner', 'head', 'bursar'], module: 'fees', params: [], build: billsTable },
  { key: 'payments', label: 'Payments', roles: ['owner', 'head', 'bursar'], module: 'fees', params: [], build: paymentsTable },
  { key: 'expenses', label: 'Expenses', roles: ['owner', 'head', 'bursar'], module: 'fees', params: [], build: expensesTable },
  { key: 'attendance', label: 'Attendance', roles: ['owner', 'head'], module: 'attendance', params: ['range'], build: attendanceTable },
  { key: 'results', label: 'Marks and results', roles: ['owner', 'head'], module: 'marks', params: ['term'], build: resultsTable },
  { key: 'staff', label: 'Staff', roles: ['owner'], module: null, params: [], build: staffTable },
];

async function pupilsTable(sid: string, p: Params): Promise<Table> {
  const rows = (await pool.query(
    `SELECT p.id, p.admission_no, p.first_name, p.last_name, p.sex, p.date_of_birth, p.status, cp.name AS campus, c.name AS class_name, s.name AS stream, p.admitted_on, p.left_on, p.notes
     FROM pupils p JOIN streams s ON s.id=p.stream_id JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=p.campus_id
     WHERE p.school_id=$1 AND ($2::uuid IS NULL OR p.campus_id=$2) ORDER BY cp.name, c.sort_order, s.name, p.last_name, p.first_name`, [sid, p.scope])).rows;
  const gs = (await pool.query(
    `SELECT pg.pupil_id, g.name, g.phone, g.relationship, g.has_whatsapp, g.messages_opt_out, pg.is_primary FROM pupil_guardians pg JOIN guardians g ON g.id=pg.guardian_id
     WHERE pg.pupil_id = ANY($1::uuid[]) ORDER BY pg.is_primary DESC, g.created_at`, [rows.map((r) => r.id)])).rows;
  const by = new Map<string, any[]>();
  for (const g of gs) by.set(g.pupil_id, [...(by.get(g.pupil_id) ?? []), g]);
  const gh = [1, 2, 3, 4].flatMap((n) => [`guardian${n}_name`, `guardian${n}_phone`, `guardian${n}_relationship`, `guardian${n}_whatsapp`, `guardian${n}_no_messages`]);
  return {
    headers: ['admission_no', 'first_name', 'last_name', 'sex', 'date_of_birth', 'status', 'campus', 'class', 'stream', 'admitted_on', 'left_on', 'notes', ...gh],
    rows: rows.map((r) => [r.admission_no, r.first_name, r.last_name, r.sex, r.date_of_birth, r.status, r.campus, r.class_name, r.stream, r.admitted_on, r.left_on, r.notes,
      ...[0, 1, 2, 3].flatMap((i) => { const g = by.get(r.id)?.[i]; return g ? [g.name, g.phone, g.relationship, g.has_whatsapp, g.messages_opt_out] : ['', '', '', '', '']; })]),
  };
}
async function billsTable(sid: string, p: Params): Promise<Table> {
  const rows = (await pool.query(
    `SELECT y.name AS year_name, t.number, p.admission_no, p.first_name, p.last_name, cp.name AS campus, c.name AS class_name, s.name AS stream, b.total,
       COALESCE((SELECT SUM(bl.amount) FROM bill_lines bl WHERE bl.bill_id=b.id AND bl.kind <> 'arrears'),0)::bigint AS charges,
       COALESCE((SELECT SUM(bl.amount) FROM bill_lines bl WHERE bl.bill_id=b.id AND bl.kind = 'arrears'),0)::bigint AS arrears,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.pupil_id=b.pupil_id AND pay.term_id=b.term_id AND pay.voided_at IS NULL),0)::bigint AS paid_in_term
     FROM bills b JOIN terms t ON t.id=b.term_id JOIN academic_years y ON y.id=t.academic_year_id JOIN pupils p ON p.id=b.pupil_id JOIN streams s ON s.id=p.stream_id
     JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=p.campus_id
     WHERE b.school_id=$1 AND ($2::uuid IS NULL OR p.campus_id=$2) ORDER BY t.start_date, cp.name, c.sort_order, p.last_name`, [sid, p.scope])).rows;
  return {
    headers: ['year', 'term', 'admission_no', 'first_name', 'last_name', 'campus', 'class', 'stream', 'charges_mk', 'arrears_brought_forward_mk', 'bill_total_mk', 'paid_in_term_mk'],
    rows: rows.map((r) => [r.year_name, r.number, r.admission_no, r.first_name, r.last_name, r.campus, r.class_name, r.stream, r.charges, r.arrears, r.total, r.paid_in_term]),
  };
}
async function paymentsTable(sid: string, p: Params): Promise<Table> {
  const rows = (await pool.query(
    `SELECT pay.paid_on, pay.receipt_no, pu.admission_no, pu.first_name, pu.last_name, cp.name AS campus, t.number AS term_no, y.name AS year_name, pay.amount, pay.method, pay.reference,
       u.full_name AS recorded_by, pay.voided_at, pay.void_reason
     FROM payments pay JOIN pupils pu ON pu.id=pay.pupil_id JOIN campuses cp ON cp.id=pay.campus_id JOIN terms t ON t.id=pay.term_id JOIN academic_years y ON y.id=t.academic_year_id
     LEFT JOIN users u ON u.id=pay.recorded_by WHERE pay.school_id=$1 AND ($2::uuid IS NULL OR pay.campus_id=$2) ORDER BY pay.paid_on, pay.receipt_no`, [sid, p.scope])).rows;
  return {
    headers: ['paid_on', 'receipt_no', 'admission_no', 'first_name', 'last_name', 'campus', 'year', 'term', 'amount_mk', 'method', 'reference', 'recorded_by', 'status', 'void_reason'],
    rows: rows.map((r) => [r.paid_on, r.receipt_no, r.admission_no, r.first_name, r.last_name, r.campus, r.year_name, r.term_no, r.amount, r.method, r.reference, r.recorded_by, r.voided_at ? 'voided' : 'valid', r.void_reason]),
  };
}
async function expensesTable(sid: string, p: Params): Promise<Table> {
  const rows = (await pool.query(
    `SELECT e.spent_on, cp.name AS campus, c.name AS category, e.amount, e.paid_to, e.method, e.reference, e.note, u.full_name AS recorded_by, e.voided_at, e.void_reason
     FROM expenses e JOIN campuses cp ON cp.id=e.campus_id JOIN expense_categories c ON c.id=e.category_id LEFT JOIN users u ON u.id=e.recorded_by
     WHERE e.school_id=$1 AND ($2::uuid IS NULL OR e.campus_id=$2) ORDER BY e.spent_on, e.created_at`, [sid, p.scope])).rows;
  return {
    headers: ['spent_on', 'campus', 'category', 'amount_mk', 'paid_to', 'method', 'reference', 'note', 'recorded_by', 'status', 'void_reason'],
    rows: rows.map((r) => [r.spent_on, r.campus, r.category, r.amount, r.paid_to, r.method, r.reference, r.note, r.recorded_by, r.voided_at ? 'voided' : 'valid', r.void_reason]),
  };
}
async function attendanceTable(sid: string, p: Params): Promise<Table> {
  const rows = (await pool.query(
    `SELECT a.date, cp.name AS campus, c.name AS class_name, s.name AS stream, pu.admission_no, pu.first_name, pu.last_name, a.status
     FROM attendance a JOIN pupils pu ON pu.id=a.pupil_id JOIN streams s ON s.id=a.stream_id JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=s.campus_id
     WHERE a.school_id=$1 AND ($2::uuid IS NULL OR s.campus_id=$2) AND ($3::date IS NULL OR a.date >= $3) AND ($4::date IS NULL OR a.date <= $4)
     ORDER BY a.date, cp.name, c.sort_order, s.name, pu.last_name`, [sid, p.scope, p.from ?? null, p.to ?? null])).rows;
  return {
    headers: ['date', 'campus', 'class', 'stream', 'admission_no', 'first_name', 'last_name', 'status'],
    rows: rows.map((r) => [r.date, r.campus, r.class_name, r.stream, r.admission_no, r.first_name, r.last_name, r.status]),
  };
}
async function resultsTable(sid: string, p: Params): Promise<Table> {
  if (!p.termId) throw new HttpError(400, 'Choose a term');
  const term = (await pool.query('SELECT 1 FROM terms WHERE id=$1 AND school_id=$2', [p.termId, sid])).rowCount;
  if (!term) throw new HttpError(404, 'Term not found');
  const streams = (await pool.query(
    `SELECT s.id, s.name, c.name AS class_name, cp.name AS campus_name FROM streams s JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=s.campus_id
     WHERE s.school_id=$1 AND ($2::uuid IS NULL OR s.campus_id=$2) ORDER BY cp.name, c.sort_order, s.name`, [sid, p.scope])).rows;
  const subjects: string[] = [];
  const out: { head: unknown[]; marks: Map<string, number> }[] = [];
  for (const s of streams) {
    const sheet = await buildSheet(pool, sid, s.id, p.termId);
    const names = new Map(sheet.subjects.map((x) => [x.id, x.name]));
    for (const n of names.values()) if (!subjects.includes(n)) subjects.push(n);
    for (const pu of sheet.pupils) {
      if (!Object.keys(pu.subjects).length) continue;
      const marks = new Map<string, number>();
      for (const [sid2, v] of Object.entries(pu.subjects)) marks.set(names.get(sid2)!, v.percent);
      out.push({ head: [s.campus_name, s.class_name, s.name, pu.admission_no, pu.name, pu.average, pu.points, pu.position], marks });
    }
  }
  return {
    headers: ['campus', 'class', 'stream', 'admission_no', 'pupil', 'average_percent', 'points', 'position', ...subjects.map((n) => `${n} %`)],
    rows: out.map((o) => [...o.head, ...subjects.map((n) => o.marks.get(n) ?? '')]),
  };
}
async function staffTable(sid: string): Promise<Table> {
  // no password hash, token version or lock fields
  const rows = (await pool.query(
    `SELECT u.full_name, u.phone, u.role, cp.name AS campus, u.is_active, u.created_at FROM users u LEFT JOIN campuses cp ON cp.id=u.campus_id WHERE u.school_id=$1 ORDER BY u.role, u.full_name`, [sid])).rows;
  return { headers: ['name', 'phone', 'role', 'campus', 'active', 'created_at'], rows: rows.map((r) => [r.full_name, r.phone, r.role, r.campus, r.is_active, r.created_at]) };
}

async function enabledModules(sid: string) {
  return new Set((await pool.query('SELECT module FROM school_modules WHERE school_id=$1 AND enabled', [sid])).rows.map((r) => r.module as string));
}
const allowed = (d: Dataset, role: Role, mods: Set<string>) => d.roles.includes(role) && (!d.module || mods.has(d.module));

const query = z.object({
  campus_id: z.preprocess(emptyToUndef, uuid.optional()), from: z.preprocess(emptyToUndef, dateStr.optional()), to: z.preprocess(emptyToUndef, dateStr.optional()),
  term_id: z.preprocess(emptyToUndef, uuid.optional()),
});

/** "Your data is yours": CSV downloads (UTF-8 with a BOM for Excel, formula-safe) and, for the owner, one ZIP of everything. Every download is audited. */
export function exportRoutes() {
  const r = Router();
  const staff = requireRole('owner', 'head', 'bursar');

  r.get('/export/datasets', staff, async (req, res) => {
    const mods = await enabledModules(req.user!.school_id);
    res.json({ datasets: DATASETS.filter((d) => allowed(d, req.user!.role, mods)).map((d) => ({ key: d.key, label: d.label, params: d.params })), zip: req.user!.role === 'owner' });
  });

  r.get('/export/all.zip', requireRole('owner'), async (req, res) => {
    const sid = req.user!.school_id;
    const mods = await enabledModules(sid);
    const files: { name: string; data: string }[] = [];
    const counts: Record<string, number> = {};
    for (const d of DATASETS) {
      if (!allowed(d, 'owner', mods)) continue;
      if (d.key === 'results') {
        const terms = (await pool.query(
          `SELECT t.id, t.number, y.name AS year_name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id
           WHERE t.school_id=$1 AND EXISTS (SELECT 1 FROM assessments a WHERE a.term_id=t.id) ORDER BY t.start_date`, [sid])).rows;
        for (const t of terms) {
          const tb = await d.build(sid, { scope: null, termId: t.id });
          files.push({ name: `results-${String(t.year_name).replace(/[^A-Za-z0-9-]+/g, '_')}-term-${t.number}.csv`, data: toCsv(tb.headers, tb.rows) });
          counts[`results term ${t.number}`] = tb.rows.length;
        }
        continue;
      }
      const tb = await d.build(sid, { scope: null });
      files.push({ name: `${d.key}.csv`, data: toCsv(tb.headers, tb.rows) });
      counts[d.key] = tb.rows.length;
    }
    const school = (await pool.query('SELECT name FROM schools WHERE id=$1', [sid])).rows[0];
    files.push({ name: 'README.txt', data: `All of ${school.name}'s data, exported ${todayStr()}.\r\nEach file is a CSV (UTF-8) that opens in Excel or Google Sheets.\r\nMoney is in whole kwacha. Voided payments and expenses are kept and marked "voided".\r\nThe staff file has no passwords.\r\n` });
    await audit(pool, sid, req.user!.id, 'export.zip', 'export', null, null, { files: files.length, counts });
    const zip = makeZip(files, now());
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="school-data-${todayStr()}.zip"`, 'Content-Length': String(zip.length) });
    res.end(zip);
  });

  r.get('/export/:file', staff, async (req: Request, res) => {
    const m = /^([a-z]+)\.csv$/.exec(String(req.params.file));
    const d = m && DATASETS.find((x) => x.key === m[1]);
    if (!d) throw new HttpError(404, 'Not found');
    const sid = req.user!.school_id;
    const mods = await enabledModules(sid);
    if (!d.roles.includes(req.user!.role)) throw new HttpError(403, 'You are not allowed to download this');
    if (d.module && !mods.has(d.module)) throw new HttpError(403, `The ${d.module} module is switched off for this school`);
    const q = query.parse(req.query);
    const scope = campusScope(req, q.campus_id ?? null);
    if (q.from && q.to && q.from > q.to) throw new HttpError(400, 'The start date is after the end date');
    if (d.key === 'attendance' && q.from && q.to && (Date.parse(q.to) - Date.parse(q.from)) / 86400000 > 400) throw new HttpError(400, 'Choose a period of up to a year');
    const tb = await d.build(sid, { scope, from: q.from, to: q.to, termId: q.term_id });
    await audit(pool, sid, req.user!.id, 'export.csv', 'export', d.key, null, { dataset: d.key, rows: tb.rows.length, campus_id: scope, from: q.from ?? null, to: q.to ?? null, term_id: q.term_id ?? null });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${d.key}-${todayStr()}.csv"` });
    res.send(toCsv(tb.headers, tb.rows));
  });
  return r;
}
