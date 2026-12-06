import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { campusScope, requireModule, requireRole } from '../auth';
import { HttpError, todayStr } from '../util';
import { dateStr, money, tx, uuid } from '../http';
import { parseCsv } from '../csv';
import { recordPayment } from '../payments';
import { queueReceipt } from '../messages/service';

const finance = [requireRole('owner', 'head', 'bursar'), requireModule('fees')];
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 5000;
const METHODS = ['airtel_money', 'tnm_mpamba'] as const;

const csvBody = z.string().max(MAX_BYTES + 1024, 'The file is too big (2 MB at most)');
const col = z.number().int().min(0).max(200);
const mapping = z.object({ date: col, amount: col, reference: col, txn_id: col });
type Mapping = z.infer<typeof mapping>;

const tooBig = (csv: string) => { if (Buffer.byteLength(csv, 'utf8') > MAX_BYTES) throw new HttpError(413, 'The file is too big (2 MB at most)'); };

/** "2026-12-01", "01/12/2026", "1-12-2026 14:03", "2026/12/01 14:03:11". Day first for the slash and dash forms, as in Malawi. */
export function parseStatementDate(s: string): string | null {
  const t = s.trim();
  let y: number, m: number, d: number;
  let x = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:[ T].*)?$/.exec(t);
  if (x) { y = +x[1]; m = +x[2]; d = +x[3]; }
  else if ((x = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})(?:[ T].*)?$/.exec(t))) { d = +x[1]; m = +x[2]; y = +x[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
/** "MK 45,000.00" -> 45000. Negative, zero and non-whole amounts return null / are handled by the caller. */
export function parseStatementAmount(s: string): number | null {
  const cleaned = s.replace(/[^0-9.\-]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Math.abs(n - Math.round(n)) < 0.005 ? Math.round(n) : null;
}
/** Admission numbers found in a piece of text: whole tokens only, so "1001" does not match inside "21001". */
export function tokens(text: string): string[] { return text.toLowerCase().match(/[a-z0-9][a-z0-9\-\/]*/g) ?? []; }

export function importRoutes() {
  const r = Router();

  r.get('/import/mapping', ...finance, async (req, res) => {
    const m = (await pool.query(`SELECT mapping FROM import_mappings WHERE school_id=$1 AND kind='mobile_money'`, [req.user!.school_id])).rows[0];
    res.json({ mapping: m?.mapping ?? null });
  });

  /** Step 1: read the file, give back the column names and a few rows, plus the mapping this school used last time (when its columns are still there). */
  r.post('/import/parse', ...finance, async (req, res) => {
    const b = z.object({ csv: csvBody }).parse(req.body);
    tooBig(b.csv);
    const { rows, delimiter } = parseCsv(b.csv);
    if (rows.length < 2) throw new HttpError(400, 'The file has no rows. Check that it is the statement CSV.');
    if (rows.length > MAX_ROWS + 1) throw new HttpError(400, `The file has more than ${MAX_ROWS} rows. Export a shorter period.`);
    const columns = rows[0].map((c) => c.trim());
    const saved = (await pool.query(`SELECT mapping FROM import_mappings WHERE school_id=$1 AND kind='mobile_money'`, [req.user!.school_id])).rows[0]?.mapping as
      { names: Record<keyof Mapping, string>; method?: string } | undefined;
    let suggested: Mapping | null = null;
    if (saved?.names) {
      const idx = (n: string) => columns.findIndex((c) => c === n);
      const m = { date: idx(saved.names.date), amount: idx(saved.names.amount), reference: idx(saved.names.reference), txn_id: idx(saved.names.txn_id) };
      if (Object.values(m).every((i) => i >= 0)) suggested = m;
    }
    res.json({ columns, delimiter, row_count: rows.length - 1, sample: rows.slice(1, 6), mapping: suggested, method: saved?.method ?? null });
  });

  /** Step 2: with the columns chosen, propose a match for each row. Nothing is saved. */
  r.post('/import/match', ...finance, async (req, res) => {
    const b = z.object({ csv: csvBody, mapping, method: z.enum(METHODS), remember: z.boolean().default(true) }).parse(req.body);
    tooBig(b.csv);
    const sid = req.user!.school_id;
    const scope = campusScope(req);
    const { rows } = parseCsv(b.csv);
    if (rows.length > MAX_ROWS + 1) throw new HttpError(400, `The file has more than ${MAX_ROWS} rows. Export a shorter period.`);
    const header = rows[0] ?? [];
    for (const k of Object.keys(b.mapping) as (keyof Mapping)[]) if (b.mapping[k] >= header.length) throw new HttpError(400, 'A chosen column is not in the file');
    const pupils = (await pool.query(
      `SELECT p.id, p.admission_no, p.first_name, p.last_name, p.status, p.campus_id, c.name AS class_name, s.name AS stream_name FROM pupils p JOIN streams s ON s.id=p.stream_id JOIN classes c ON c.id=s.class_id
       WHERE p.school_id=$1`, [sid])).rows;
    const byAdm = new Map<string, any[]>();
    for (const p of pupils) { const k = p.admission_no.toLowerCase(); byAdm.set(k, [...(byAdm.get(k) ?? []), p]); }
    const known = new Set((await pool.query(`SELECT reference FROM payments WHERE school_id=$1 AND voided_at IS NULL AND reference IS NOT NULL AND method IN ('airtel_money','tnm_mpamba')`, [sid])).rows.map((x) => String(x.reference).trim().toLowerCase()));
    const seen = new Set<string>();
    const today = todayStr();
    const out = rows.slice(1).map((cells, i) => {
      const get = (k: keyof Mapping) => (cells[b.mapping[k]] ?? '').trim();
      const text = get('reference'), txn = get('txn_id');
      const date = parseStatementDate(get('date'));
      const amount = parseStatementAmount(get('amount'));
      const base = { row: i + 2, date, amount, text: text.slice(0, 200), txn_id: txn, pupil: null as any };
      if (!date) return { ...base, status: 'invalid', note: 'Could not read the date' };
      if (date > today) return { ...base, status: 'invalid', note: 'The date is in the future' };
      if (amount === null) return { ...base, status: 'invalid', note: 'Could not read the amount' };
      if (amount <= 0) return { ...base, status: 'ignored', note: 'Not money received' };
      if (amount > 100_000_000) return { ...base, status: 'invalid', note: 'The amount is too large' };
      if (!txn) return { ...base, status: 'invalid', note: 'No transaction ID' };
      const key = txn.toLowerCase();
      if (known.has(key)) return { ...base, status: 'duplicate', note: 'This transaction ID is already recorded as a payment' };
      if (seen.has(key)) return { ...base, status: 'duplicate', note: 'This transaction ID appears twice in the file' };
      seen.add(key);
      const hits = [...new Set(tokens(text).filter((t) => byAdm.has(t)))];
      if (!hits.length) return { ...base, status: 'unmatched', note: 'No admission number in the reference' };
      if (hits.length > 1) return { ...base, status: 'unmatched', note: 'More than one admission number in the reference' };
      const p = byAdm.get(hits[0])![0];
      const pupil = { id: p.id, name: `${p.first_name} ${p.last_name}`, admission_no: p.admission_no, class: `${p.class_name} ${p.stream_name}` };
      if (scope && p.campus_id !== scope) return { ...base, status: 'unmatched', note: 'That pupil is on another campus', pupil: null };
      if (p.status !== 'active') return { ...base, status: 'unmatched', note: `That pupil has ${p.status}`, pupil };
      return { ...base, status: 'matched', note: '', pupil };
    });
    if (b.remember) {
      const names = { date: header[b.mapping.date].trim(), amount: header[b.mapping.amount].trim(), reference: header[b.mapping.reference].trim(), txn_id: header[b.mapping.txn_id].trim() };
      await pool.query(
        `INSERT INTO import_mappings(school_id, kind, mapping) VALUES ($1,'mobile_money',$2) ON CONFLICT (school_id, kind) DO UPDATE SET mapping=$2, updated_at=now()`,
        [sid, JSON.stringify({ names, method: b.method })]);
    }
    const count = (s: string) => out.filter((x) => x.status === s).length;
    res.json({ rows: out, counts: { matched: count('matched'), unmatched: count('unmatched'), duplicate: count('duplicate'), invalid: count('invalid'), ignored: count('ignored') } });
  });

  /** Step 3: record the ticked rows as normal payments (with receipts), all in one transaction. A transaction ID already recorded is skipped, never doubled. */
  r.post('/import/commit', ...finance, async (req, res) => {
    const b = z.object({
      method: z.enum(METHODS),
      rows: z.array(z.object({ pupil_id: uuid, amount: money(1), date: dateStr, txn_id: z.string().trim().min(1).max(80) })).min(1, 'Tick at least one row').max(500),
    }).parse(req.body);
    const sid = req.user!.school_id;
    const scope = campusScope(req);
    const today = todayStr();
    const term = (await pool.query('SELECT id FROM terms WHERE school_id=$1 AND is_current', [sid])).rows[0];
    if (!term) throw new HttpError(409, 'No current term is set. Ask the owner to set one in Settings.');
    if (b.rows.some((x) => x.date > today)) throw new HttpError(400, 'A payment date cannot be in the future');
    const result = await tx(async (c) => {
      await c.query('SELECT 1 FROM schools WHERE id=$1 FOR UPDATE', [sid]); // the same lock receipt numbering uses: two imports of one file cannot both pass the duplicate check
      const made: { id: string; pupil_id: string; receipt_no: string; amount: number }[] = [];
      const skipped: { txn_id: string; reason: string }[] = [];
      const seen = new Set<string>();
      for (const x of b.rows) {
        const key = x.txn_id.toLowerCase();
        const dup = seen.has(key) || (await c.query(`SELECT 1 FROM payments WHERE school_id=$1 AND voided_at IS NULL AND lower(reference)=$2`, [sid, key])).rowCount;
        if (dup) { skipped.push({ txn_id: x.txn_id, reason: 'Already recorded' }); continue; }
        seen.add(key);
        const p = (await c.query(`SELECT id, campus_id, status FROM pupils WHERE id=$1 AND school_id=$2 AND ($3::uuid IS NULL OR campus_id=$3)`, [x.pupil_id, sid, scope])).rows[0];
        if (!p) throw new HttpError(404, 'A pupil in the list was not found');
        if (p.status !== 'active') throw new HttpError(400, 'A pupil in the list is no longer active');
        const { payment } = await recordPayment(c, { schoolId: sid, campusId: p.campus_id, pupilId: p.id, termId: term.id, amount: x.amount, method: b.method, reference: x.txn_id, paidOn: x.date, userId: req.user!.id });
        made.push({ id: payment.id, pupil_id: p.id, receipt_no: payment.receipt_no, amount: x.amount });
      }
      await audit(c, sid, req.user!.id, 'import.commit', 'payment_import', null, null, { method: b.method, recorded: made.length, skipped: skipped.length, total: made.reduce((s, m) => s + m.amount, 0) });
      return { made, skipped };
    });
    for (const m of result.made) await queueReceipt(sid, m.id, req.user!.id);
    res.status(201).json({ recorded: result.made.length, total: result.made.reduce((s, m) => s + m.amount, 0), skipped: result.skipped, receipts: result.made.map((m) => ({ id: m.id, receipt_no: m.receipt_no })) });
  });

  return r;
}
