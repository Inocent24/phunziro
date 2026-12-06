import { randomUUID } from 'crypto';
import { Request, Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { campusScope, requireModule, requireRole } from '../auth';
import { HttpError } from '../util';
import { dateStr, emptyToUndef, money, tx, uuid } from '../http';
import { buildSheet } from '../results';
import { loadTerm } from '../teaching';
import { channelStatus } from '../messages/providers';
import { smsSegments, rates } from '../messages/segments';
import { loadPlan, instalmentsDue } from '../messages/instalments';
import {
  PLACEHOLDERS, PLACEHOLDER_HELP, SAMPLE_VARS, TEMPLATE_KEYS, TEMPLATE_LABEL, DEFAULT_TEMPLATES, TemplateKey, loadTemplate, renderTemplate, unknownPlaceholders,
} from '../messages/templates';
import { buildCtx, creditBalance, getSettings, insertPlanned, loadBriefs, mkText, planPupil, Planned, requeue } from '../messages/service';
import { intlDigits } from '../messages/providers';

const senders = [requireRole('owner', 'head', 'bursar'), requireModule('messages')];
const heads = [requireRole('owner', 'head'), requireModule('messages')];
const MAX_RECIPIENTS = 2000;
const KINDS = ['fee_reminder', 'results_ready', 'general_notice'] as const;
const tkey = z.enum(TEMPLATE_KEYS);

async function moduleOn(schoolId: string, m: string) {
  return !!(await pool.query('SELECT 1 FROM school_modules WHERE school_id=$1 AND module=$2 AND enabled', [schoolId, m])).rowCount;
}

const target = z.object({
  kind: z.enum(KINDS),
  campus_id: z.preprocess(emptyToUndef, uuid.optional()), class_id: z.preprocess(emptyToUndef, uuid.optional()), stream_id: z.preprocess(emptyToUndef, uuid.optional()),
  min_balance: z.number().int().min(1).max(100_000_000).default(1),
  term_id: z.preprocess(emptyToUndef, uuid.optional()),
  notice: z.string().trim().min(3, 'Write the notice').max(300).optional(),
  include_all_guardians: z.boolean().default(false),
});
type Target = z.infer<typeof target>;

/** Which pupils, and what each message says. Scope rules: the owner may pick a campus or none (all); everyone else is held to their own campus. */
async function resolve(req: Request, t: Target) {
  const u = req.user!;
  const sid = u.school_id;
  const scope = campusScope(req, t.campus_id ?? null);
  if (t.stream_id) {
    const s = (await pool.query('SELECT campus_id FROM streams WHERE id=$1 AND school_id=$2', [t.stream_id, sid])).rows[0];
    if (!s || (scope && s.campus_id !== scope)) throw new HttpError(404, 'Class not found');
  }
  if (t.class_id && !(await pool.query('SELECT 1 FROM classes WHERE id=$1 AND school_id=$2', [t.class_id, sid])).rowCount) throw new HttpError(404, 'Class not found');
  const school = (await pool.query('SELECT name, term_label, hold_reports_until_fees_cleared AS hold FROM schools WHERE id=$1', [sid])).rows[0];
  const filt = [sid, scope, t.class_id ?? null, t.stream_id ?? null];
  const base = `FROM pupils p JOIN streams s ON s.id=p.stream_id WHERE p.school_id=$1 AND p.status='active' AND ($2::uuid IS NULL OR p.campus_id=$2)
    AND ($3::uuid IS NULL OR s.class_id=$3) AND ($4::uuid IS NULL OR p.stream_id=$4)`;
  const vars = new Map<string, Record<string, string>>();
  let ids: string[] = [];
  let termId: string | null = null;
  let held = 0;
  let key: TemplateKey;
  if (t.kind === 'fee_reminder') {
    if (!(await moduleOn(sid, 'fees'))) throw new HttpError(403, 'The fees module is switched off for this school');
    key = 'fee_reminder';
    const cur = (await pool.query('SELECT id, number FROM terms WHERE school_id=$1 AND is_current', [sid])).rows[0];
    termId = cur?.id ?? null;
    const rows = (await pool.query(
      `SELECT p.id, (b.charges - b.paid) AS balance FROM pupils p JOIN streams s ON s.id=p.stream_id JOIN pupil_balances b ON b.pupil_id=p.id
       WHERE p.school_id=$1 AND p.status='active' AND ($2::uuid IS NULL OR p.campus_id=$2) AND ($3::uuid IS NULL OR s.class_id=$3) AND ($4::uuid IS NULL OR p.stream_id=$4)
         AND b.charges - b.paid >= $5 ORDER BY p.last_name, p.first_name LIMIT ${MAX_RECIPIENTS + 1}`, [...filt, t.min_balance])).rows;
    ids = rows.map((r) => r.id);
    const due = termId ? await instalmentsDue(pool, sid, termId, ids) : new Map();
    for (const r of rows) vars.set(r.id, { balance: mkText(Number(r.balance)), term: cur ? `${school.term_label} ${cur.number}` : '', instalment: due.get(r.id)?.text ?? '' });
  } else if (t.kind === 'results_ready') {
    if (u.role === 'bursar') throw new HttpError(403, 'You are not allowed to do this');
    if (!(await moduleOn(sid, 'marks'))) throw new HttpError(403, 'The marks module is switched off for this school');
    if (!t.stream_id) throw new HttpError(400, 'Choose the class to send results for');
    key = 'results_ready';
    const term = await loadTerm(sid, t.term_id);
    termId = term.id;
    const sheet = await buildSheet(pool, sid, t.stream_id, term.id);
    const feesOn = await moduleOn(sid, 'fees');
    const owing = school.hold && feesOn && sheet.pupils.length
      ? new Set((await pool.query('SELECT pupil_id FROM pupil_balances WHERE pupil_id = ANY($1::uuid[]) AND charges - paid > 0', [sheet.pupils.map((p) => p.id)])).rows.map((x) => x.pupil_id as string))
      : new Set<string>();
    for (const p of sheet.pupils) {
      if (p.status !== 'active' || p.average === null || p.position === null) continue;
      if (owing.has(p.id)) { held++; continue; } // report-card hold: no results message for a pupil whose card is held
      ids.push(p.id);
      vars.set(p.id, {
        average: `${p.average}%`, position: `${p.position} of ${sheet.ranked}`, term: `${school.term_label} ${term.number}`,
        points: sheet.scheme?.points_based && p.points !== null ? ` Points ${p.points}.` : '',
      });
    }
  } else {
    if (u.role === 'bursar') throw new HttpError(403, 'You are not allowed to do this');
    if (!t.notice) throw new HttpError(400, 'Write the notice');
    key = 'general_notice';
    const rows = (await pool.query(`SELECT p.id ${base} ORDER BY p.last_name, p.first_name LIMIT ${MAX_RECIPIENTS + 1}`, filt)).rows;
    ids = rows.map((r) => r.id);
    for (const r of rows) vars.set(r.id, { notice: t.notice });
  }
  if (ids.length > MAX_RECIPIENTS) throw new HttpError(400, `That is more than ${MAX_RECIPIENTS} pupils. Pick a campus, class or stream.`);
  const ctx = await buildCtx(pool, sid, key, t.include_all_guardians);
  const briefs = await loadBriefs(pool, sid, ids);
  const byId = new Map(briefs.map((b) => [b.id, b]));
  const planned: Planned[] = [];
  let optedOut = 0, noGuardian = 0;
  for (const id of ids) {
    const b = byId.get(id);
    if (!b) continue;
    const pl = planPupil(ctx, b, vars.get(id) ?? {});
    planned.push(...pl.messages);
    optedOut += pl.opted_out;
    noGuardian += pl.no_guardian;
  }
  return { ctx, key, planned, pupils: ids.length, held, optedOut, noGuardian, termId, scope, briefs: byId };
}

const scopeAudit = (t: Target) => ({ kind: t.kind, campus_id: t.campus_id ?? null, class_id: t.class_id ?? null, stream_id: t.stream_id ?? null, min_balance: t.kind === 'fee_reminder' ? t.min_balance : undefined, term_id: t.term_id ?? null, include_all_guardians: t.include_all_guardians });

async function creditPicture(schoolId: string, planned: Planned[]) {
  const s = await getSettings(pool, schoolId);
  const credits = planned.reduce((n, m) => n + m.credits, 0);
  const balance = s.billing_mode === 'credits' ? await creditBalance(pool, schoolId) : null;
  return { billing_mode: s.billing_mode, credits_needed: credits, credits_balance: balance, enough: balance === null || balance >= credits };
}

export function messageRoutes() {
  const r = Router();

  // ---- settings and credits ----
  r.get('/messages/settings', ...senders, async (req, res) => {
    const sid = req.user!.school_id;
    const s = await getSettings(pool, sid);
    res.json({
      settings: s, credit_balance: await creditBalance(pool, sid),
      channels: { sms: channelStatus('sms'), whatsapp: channelStatus('whatsapp') }, rates: rates(),
    });
  });
  r.patch('/messages/settings', requireRole('owner'), requireModule('messages'), async (req, res) => {
    const b = z.object({
      billing_mode: z.enum(['included', 'credits']), send_receipts: z.boolean(), send_absence_alerts: z.boolean(),
      quiet_start: z.number().int().min(0).max(23), quiet_end: z.number().int().min(0).max(23),
    }).partial().parse(req.body);
    const sid = req.user!.school_id;
    const cur = await getSettings(pool, sid);
    const m = { ...cur, ...b };
    await pool.query(
      `INSERT INTO message_settings(school_id, billing_mode, send_receipts, send_absence_alerts, quiet_start, quiet_end) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (school_id) DO UPDATE SET billing_mode=$2, send_receipts=$3, send_absence_alerts=$4, quiet_start=$5, quiet_end=$6, updated_at=now()`,
      [sid, m.billing_mode, m.send_receipts, m.send_absence_alerts, m.quiet_start, m.quiet_end]);
    await audit(pool, sid, req.user!.id, 'messages.settings', 'message_settings', sid, cur, m);
    res.json({ settings: m });
  });
  r.get('/messages/credits', requireRole('owner'), requireModule('messages'), async (req, res) => {
    const sid = req.user!.school_id;
    const history = (await pool.query(
      `SELECT l.id, l.amount, l.reason, l.note, l.created_at, l.message_id FROM message_credit_ledger l WHERE l.school_id=$1 AND l.reason IN ('top_up','adjustment')
       ORDER BY l.id DESC LIMIT 50`, [sid])).rows;
    const used = Number((await pool.query(`SELECT COALESCE(-SUM(amount),0)::bigint AS n FROM message_credit_ledger WHERE school_id=$1 AND reason IN ('send','refund')`, [sid])).rows[0].n);
    res.json({ balance: await creditBalance(pool, sid), used, history });
  });

  // ---- templates ----
  r.get('/messages/templates', ...senders, async (req, res) => {
    const sid = req.user!.school_id;
    const templates = [];
    for (const key of TEMPLATE_KEYS) {
      const t = await loadTemplate(pool, sid, key);
      templates.push({ key, label: TEMPLATE_LABEL[key], body: t.body, default_body: DEFAULT_TEMPLATES[key], is_default: t.is_default, whatsapp_template: t.whatsapp_template });
    }
    res.json({ templates, placeholders: PLACEHOLDERS.map((p) => ({ name: p, help: PLACEHOLDER_HELP[p], sample: SAMPLE_VARS[p] })) });
  });
  const bodyText = z.string().trim().min(5, 'The message is too short').max(600, 'The message is too long');
  r.post('/messages/templates/preview', ...senders, async (req, res) => {
    const b = z.object({ body: bodyText }).parse(req.body);
    const text = renderTemplate(b.body, SAMPLE_VARS);
    res.json({ text, unknown: unknownPlaceholders(b.body), sms: smsSegments(text) });
  });
  r.put('/messages/templates/:key', ...heads, async (req, res) => {
    const key = tkey.parse(req.params.key);
    const b = z.object({ body: bodyText, whatsapp_template: z.preprocess(emptyToUndef, z.string().trim().regex(/^[a-z0-9_]{1,255}$/, 'Template name: lowercase letters, numbers and _').optional()) }).parse(req.body);
    const bad = unknownPlaceholders(b.body);
    if (bad.length) throw new HttpError(400, `Unknown placeholder ${bad.map((x) => `{${x}}`).join(', ')}`);
    const sid = req.user!.school_id;
    const cur = await loadTemplate(pool, sid, key);
    await pool.query(
      `INSERT INTO message_templates(school_id, name, body, whatsapp_template, updated_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (school_id, name) DO UPDATE SET body=$3, whatsapp_template=$4, updated_by=$5, updated_at=now()`, [sid, key, b.body, b.whatsapp_template ?? null, req.user!.id]);
    await audit(pool, sid, req.user!.id, 'messages.template', 'message_template', key, { body: cur.body, whatsapp_template: cur.whatsapp_template }, b);
    res.json({ ok: true });
  });
  r.delete('/messages/templates/:key', ...heads, async (req, res) => {
    const key = tkey.parse(req.params.key);
    const sid = req.user!.school_id;
    const cur = await loadTemplate(pool, sid, key);
    await pool.query('DELETE FROM message_templates WHERE school_id=$1 AND name=$2', [sid, key]);
    await audit(pool, sid, req.user!.id, 'messages.template_reset', 'message_template', key, { body: cur.body }, null);
    res.json({ ok: true });
  });

  // ---- send ----
  r.post('/messages/preview', ...senders, async (req, res) => {
    const t = target.parse(req.body);
    const x = await resolve(req, t);
    const sms = x.planned.filter((m) => m.channel === 'sms').length;
    res.json({
      pupils: x.pupils, messages: x.planned.length, by_channel: { sms, whatsapp: x.planned.length - sms }, opted_out: x.optedOut, no_guardian: x.noGuardian, held: x.held,
      est_cost_tambala: x.planned.reduce((n, m) => n + m.est_cost_tambala, 0),
      sample: x.planned.slice(0, 3).map((m) => ({ guardian: m.guardian_name, channel: m.channel, body: m.body, segments: m.segments })),
      ...(await creditPicture(req.user!.school_id, x.planned)),
    });
  });
  r.post('/messages/send', ...senders, async (req, res) => {
    const b = target.extend({ batch_id: uuid.optional() }).parse(req.body);
    const x = await resolve(req, b);
    if (!x.planned.length) throw new HttpError(400, 'There is nobody to send to');
    const batchId = b.batch_id ?? randomUUID();
    const queued = await tx(async (c) => {
      const n = await insertPlanned(c, { ctx: x.ctx, planned: x.planned, createdBy: req.user!.id, batchId, termId: x.termId, dedupeBase: `batch:${batchId}` });
      await audit(c, req.user!.school_id, req.user!.id, 'messages.send', 'message_batch', batchId, null, { ...scopeAudit(b), pupils: x.pupils, queued: n, held: x.held });
      return n;
    });
    res.status(201).json({ batch_id: batchId, queued, already_queued: x.planned.length - queued });
  });
  /** The free fallback: wa.me click-to-chat links (the person taps each one and sends from their own WhatsApp). Nothing is queued or charged. */
  r.post('/messages/wa-links', ...senders, async (req, res) => {
    const b = target.parse(req.body);
    const x = await resolve(req, b);
    const links = x.planned.map((m) => ({
      pupil_id: m.pupil_id, guardian: m.guardian_name, phone: m.to, text: m.body,
      url: `https://wa.me/${intlDigits(m.to)}?text=${encodeURIComponent(m.body)}`,
    }));
    await audit(pool, req.user!.school_id, req.user!.id, 'messages.wa_links', 'message_batch', null, null, { ...scopeAudit(b), links: links.length });
    res.json({ links, opted_out: x.optedOut, held: x.held });
  });

  // ---- outbox ----
  r.get('/messages', ...senders, async (req, res) => {
    const q = z.object({
      status: z.preprocess(emptyToUndef, z.enum(['queued', 'sending', 'sent', 'failed', 'skipped']).optional()),
      channel: z.preprocess(emptyToUndef, z.enum(['sms', 'whatsapp']).optional()),
      campus_id: z.preprocess(emptyToUndef, uuid.optional()), from: z.preprocess(emptyToUndef, dateStr.optional()), to: z.preprocess(emptyToUndef, dateStr.optional()),
      limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0),
    }).parse(req.query);
    const scope = campusScope(req, q.campus_id ?? null);
    const where = `m.school_id=$1 AND ($2::uuid IS NULL OR m.campus_id=$2) AND ($3::text IS NULL OR m.status=$3) AND ($4::text IS NULL OR m.channel=$4)
      AND ($5::date IS NULL OR m.created_at >= $5::date) AND ($6::date IS NULL OR m.created_at < $6::date + 1)`;
    const args = [req.user!.school_id, scope, q.status ?? null, q.channel ?? null, q.from ?? null, q.to ?? null];
    const rows = (await pool.query(
      `SELECT m.id, m.status, m.channel, m.template, m.to_phone, m.body, m.segments, m.attempts, m.error, m.provider, m.est_cost_tambala, m.cost_tambala, m.created_at, m.sent_at,
         m.pupil_id, p.first_name, p.last_name, p.admission_no
       FROM messages m LEFT JOIN pupils p ON p.id=m.pupil_id WHERE ${where} ORDER BY m.created_at DESC, m.id LIMIT ${q.limit} OFFSET ${q.offset}`, args)).rows;
    const counts = (await pool.query(`SELECT m.status, COUNT(*)::int AS n FROM messages m WHERE ${where} GROUP BY m.status`,
      [args[0], args[1], null, args[3], args[4], args[5]])).rows;
    res.json({ messages: rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) });
  });
  r.post('/messages/retry-failed', ...senders, async (req, res) => {
    const scope = campusScope(req);
    const rows = (await pool.query(
      `UPDATE messages SET status='queued', attempts=0, error=NULL, next_attempt_at=now() WHERE school_id=$1 AND status='failed' AND ($2::uuid IS NULL OR campus_id=$2) RETURNING id`,
      [req.user!.school_id, scope])).rows;
    await audit(pool, req.user!.school_id, req.user!.id, 'message.retry_all', 'message', null, null, { count: rows.length });
    res.json({ retried: rows.length });
  });
  r.post('/messages/:id/retry', ...senders, async (req, res) => {
    const ok = await requeue(pool, req.user!.school_id, req.user!.id, uuid.parse(req.params.id), campusScope(req));
    if (!ok) throw new HttpError(409, 'Only a failed or skipped message can be sent again');
    res.json({ ok: true });
  });

  // ---- instalment plan (fees) ----
  const fin = [requireRole('owner', 'head', 'bursar'), requireModule('fees')];
  r.get('/instalments', ...fin, async (req, res) => {
    const q = z.object({ term_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const term = await loadTerm(req.user!.school_id, q.term_id);
    const items = await loadPlan(pool, req.user!.school_id, term.id);
    res.json({ term_id: term.id, term_number: term.number, plan: items });
  });
  r.put('/instalments', requireRole('owner'), requireModule('fees'), async (req, res) => {
    const b = z.object({
      term_id: uuid.optional(),
      items: z.array(z.object({ percent: z.number().int().min(1).max(100).optional(), amount: money(1).optional(), due_date: z.preprocess(emptyToUndef, dateStr.optional()) })
        .refine((i) => i.percent === undefined || i.amount === undefined, 'Give a percent or an amount for an instalment, not both')).max(12),
    }).parse(req.body);
    const sid = req.user!.school_id;
    const term = await loadTerm(sid, b.term_id);
    const pcts = b.items.reduce((n, i) => n + (i.percent ?? 0), 0);
    if (pcts > 100) throw new HttpError(400, 'The percents add up to more than 100');
    const dates = b.items.map((i) => i.due_date).filter(Boolean) as string[];
    if (dates.some((d, i) => i > 0 && d < dates[i - 1])) throw new HttpError(400, 'Due dates must be in order');
    await tx(async (c) => {
      const cur = await loadPlan(c, sid, term.id);
      await c.query('DELETE FROM instalment_plans WHERE school_id=$1 AND term_id=$2', [sid, term.id]);
      if (b.items.length) {
        const plan = (await c.query('INSERT INTO instalment_plans(school_id, term_id, created_by) VALUES ($1,$2,$3) RETURNING id', [sid, term.id, req.user!.id])).rows[0];
        for (const [i, it] of b.items.entries()) {
          await c.query('INSERT INTO instalments(plan_id, seq, percent, amount, due_date) VALUES ($1,$2,$3,$4,$5)', [plan.id, i + 1, it.percent ?? null, it.amount ?? null, it.due_date ?? null]);
        }
      }
      await audit(c, sid, req.user!.id, 'instalments.set', 'term', term.id, cur, b.items);
    });
    res.json({ ok: true });
  });

  return r;
}
