import { Pool, PoolClient } from 'pg';
import { pool } from '../db';
import { config } from '../config';
import { nowMs, now } from '../clock';
import { todayStr } from '../util';
import { audit } from '../audit';
import { channelStatus, Channel, providerFor } from './providers';
import { creditsFor, estimateCost, smsSegments } from './segments';
import { loadTemplate, placeholdersIn, Placeholder, renderTemplate, TemplateKey } from './templates';

type Db = Pool | PoolClient;
export const MAX_ATTEMPTS = 3;
const BACKOFF_SEC = [60, 300]; // after the 1st and the 2nd failed attempt
const STALE_SENDING_MS = 10 * 60 * 1000;

export type MessageSettings = { billing_mode: 'included' | 'credits'; send_receipts: boolean; send_absence_alerts: boolean; quiet_start: number; quiet_end: number };
export const DEFAULT_SETTINGS: MessageSettings = { billing_mode: 'included', send_receipts: true, send_absence_alerts: false, quiet_start: 20, quiet_end: 6 };

export async function getSettings(db: Db, schoolId: string): Promise<MessageSettings> {
  const r = (await db.query('SELECT billing_mode, send_receipts, send_absence_alerts, quiet_start, quiet_end FROM message_settings WHERE school_id=$1', [schoolId])).rows[0];
  return r ?? { ...DEFAULT_SETTINGS };
}
export async function creditBalance(db: Db, schoolId: string): Promise<number> {
  return Number((await db.query('SELECT COALESCE(SUM(amount),0)::bigint AS n FROM message_credit_ledger WHERE school_id=$1', [schoolId])).rows[0].n);
}
export async function messagesOn(db: Db, schoolId: string) {
  return !!(await db.query(`SELECT 1 FROM school_modules WHERE school_id=$1 AND module='messages' AND enabled`, [schoolId])).rowCount;
}

/** Quiet hours in school time. start == end means no quiet hours. The window may cross midnight (20 to 6). */
export function inQuietHours(s: { quiet_start: number; quiet_end: number }, at: Date = now()): boolean {
  if (s.quiet_start === s.quiet_end) return false;
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, hour: '2-digit', hourCycle: 'h23' }).format(at));
  return s.quiet_start > s.quiet_end ? h >= s.quiet_start || h < s.quiet_end : h >= s.quiet_start && h < s.quiet_end;
}

// ---------------------------------------------------------------- formatting
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const mkText = (n: number) => `${n < 0 ? '-' : ''}MK ${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
export const longDate = (s: string) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return `${d} ${MON[m - 1]} ${y}`; };

// ---------------------------------------------------------------- planning (who gets what, by which channel)
export type PlanCtx = {
  schoolId: string; schoolName: string; key: TemplateKey; body: string; waTemplate: string | null; includeAll: boolean;
  waReady: boolean; settings: MessageSettings;
};
export async function buildCtx(db: Db, schoolId: string, key: TemplateKey, includeAll: boolean): Promise<PlanCtx> {
  const t = await loadTemplate(db, schoolId, key);
  const school = (await db.query('SELECT name FROM schools WHERE id=$1', [schoolId])).rows[0];
  const wa = channelStatus('whatsapp');
  // a real WhatsApp driver only sends approved templates, so a message type without one goes by SMS
  const waReady = wa.configured && (!wa.live || !!t.whatsapp_template);
  return { schoolId, schoolName: school.name, key, body: t.body, waTemplate: t.whatsapp_template, includeAll, waReady, settings: await getSettings(db, schoolId) };
}

export type PupilBrief = { id: string; campus_id: string; first_name: string; admission_no: string; class_label: string; guardians: GuardianBrief[] };
type GuardianBrief = { id: string; name: string; phone: string; is_primary: boolean; has_whatsapp: boolean; messages_opt_out: boolean };

export async function loadBriefs(db: Db, schoolId: string, pupilIds: string[]): Promise<PupilBrief[]> {
  if (!pupilIds.length) return [];
  const ps = (await db.query(
    `SELECT p.id, p.campus_id, p.first_name, p.admission_no, c.name || ' ' || s.name AS class_label
     FROM pupils p JOIN streams s ON s.id=p.stream_id JOIN classes c ON c.id=s.class_id WHERE p.id = ANY($1::uuid[]) AND p.school_id=$2`, [pupilIds, schoolId])).rows;
  const gs = (await db.query(
    `SELECT pg.pupil_id, g.id, g.name, g.phone, pg.is_primary, g.has_whatsapp, g.messages_opt_out FROM pupil_guardians pg JOIN guardians g ON g.id=pg.guardian_id
     WHERE pg.pupil_id = ANY($1::uuid[]) ORDER BY pg.is_primary DESC, g.created_at`, [pupilIds])).rows;
  return ps.map((p) => ({ ...p, guardians: gs.filter((g) => g.pupil_id === p.id) }));
}

export type Planned = {
  pupil_id: string; campus_id: string; guardian_id: string; guardian_name: string; to: string; channel: Channel; body: string; segments: number;
  est_cost_tambala: number; credits: number; wa_template: string | null; wa_params: string[] | null;
};
export type PlanResult = { messages: Planned[]; opted_out: number; no_guardian: number };

/** The messages one pupil's guardians would get. Opted-out guardians never get one. Without include-all only the main contact is considered. */
export function planPupil(ctx: PlanCtx, pupil: PupilBrief, vars: Partial<Record<Placeholder, string>>): PlanResult {
  const out: Planned[] = [];
  let opted = 0;
  const cands = ctx.includeAll ? pupil.guardians : pupil.guardians.slice(0, 1);
  if (!cands.length) return { messages: out, opted_out: 0, no_guardian: 1 };
  const seen = new Set<string>();
  for (const g of cands) {
    if (g.messages_opt_out) { opted++; continue; }
    if (seen.has(g.phone)) continue; // one phone, one message
    seen.add(g.phone);
    const body = renderTemplate(ctx.body, { pupil_first_name: pupil.first_name, admission_no: pupil.admission_no, class: pupil.class_label, school_name: ctx.schoolName, ...vars });
    const channel: Channel = g.has_whatsapp && ctx.waReady ? 'whatsapp' : 'sms';
    const segments = channel === 'sms' ? smsSegments(body).segments : 1;
    const params = channel === 'whatsapp' && ctx.waTemplate
      ? placeholdersIn(ctx.body).map((k) => (k === 'pupil_first_name' ? pupil.first_name : k === 'admission_no' ? pupil.admission_no : k === 'class' ? pupil.class_label : k === 'school_name' ? ctx.schoolName : (vars as any)[k] ?? ''))
      : null;
    out.push({
      pupil_id: pupil.id, campus_id: pupil.campus_id, guardian_id: g.id, guardian_name: g.name, to: g.phone, channel, body, segments,
      est_cost_tambala: estimateCost(channel, segments), credits: creditsFor(channel, segments), wa_template: channel === 'whatsapp' ? ctx.waTemplate : null, wa_params: params,
    });
  }
  return { messages: out, opted_out: opted, no_guardian: 0 };
}

export type Insertion = { ctx: PlanCtx; planned: Planned[]; createdBy: string | null; batchId?: string | null; termId?: string | null; paymentId?: string | null; dedupeBase: string };

/** Puts planned messages in the outbox. The dedupe key (a batch, a payment, or a pupil and day, plus the phone) makes sending the same thing twice a no-op. */
export async function insertPlanned(db: Db, i: Insertion): Promise<number> {
  let n = 0;
  for (const m of i.planned) {
    const r = await db.query(
      `INSERT INTO messages(school_id, campus_id, pupil_id, guardian_id, payment_id, term_id, batch_id, to_phone, channel, template, wa_template, wa_params, body, segments,
         est_cost_tambala, created_by, dedupe_key, next_attempt_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT (school_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [i.ctx.schoolId, m.campus_id, m.pupil_id, m.guardian_id, i.paymentId ?? null, i.termId ?? null, i.batchId ?? null, m.to, m.channel, i.ctx.key, m.wa_template,
        m.wa_params ? JSON.stringify(m.wa_params) : null, m.body, m.segments, m.est_cost_tambala, i.createdBy, `${i.dedupeBase}:${m.pupil_id}:${m.to}`, now()]);
    n += r.rowCount ?? 0;
  }
  return n;
}

// ---------------------------------------------------------------- triggers
/** After a payment is saved. Never throws: a failed message must not undo or hide a payment. */
export async function queueReceipt(schoolId: string, paymentId: string, userId: string | null): Promise<number> {
  try {
    if (!(await messagesOn(pool, schoolId))) return 0;
    const s = await getSettings(pool, schoolId);
    if (!s.send_receipts) return 0;
    const p = (await pool.query(
      `SELECT pay.id, pay.pupil_id, pay.amount, pay.receipt_no, pay.paid_on, pay.term_id, pay.voided_at, (b.charges - b.paid) AS balance
       FROM payments pay JOIN pupil_balances b ON b.pupil_id=pay.pupil_id WHERE pay.id=$1 AND pay.school_id=$2`, [paymentId, schoolId])).rows[0];
    if (!p || p.voided_at) return 0;
    const ctx = await buildCtx(pool, schoolId, 'payment_receipt', false);
    const [pupil] = await loadBriefs(pool, schoolId, [p.pupil_id]);
    if (!pupil) return 0;
    const plan = planPupil(ctx, pupil, { amount: mkText(p.amount), receipt_no: p.receipt_no, date: longDate(p.paid_on), balance: mkText(Number(p.balance)) });
    const n = await insertPlanned(pool, { ctx, planned: plan.messages, createdBy: userId, paymentId, termId: p.term_id, dedupeBase: `receipt:${paymentId}` });
    return n;
  } catch (e) {
    console.error('[messages] could not queue the receipt', e);
    return 0;
  }
}

/** After a register is saved: one absence alert per pupil per day, only for "absent". Never throws. */
export async function queueAbsenceAlerts(schoolId: string, pupilIds: string[], date: string, userId: string | null): Promise<number> {
  try {
    if (!pupilIds.length || date !== todayStr() || !(await messagesOn(pool, schoolId))) return 0;
    const s = await getSettings(pool, schoolId);
    if (!s.send_absence_alerts) return 0;
    const ctx = await buildCtx(pool, schoolId, 'absence_alert', false);
    const absent = (await pool.query(`SELECT pupil_id FROM attendance WHERE date=$1 AND status='absent' AND pupil_id = ANY($2::uuid[])`, [date, pupilIds])).rows.map((r) => r.pupil_id);
    let n = 0;
    for (const pupil of await loadBriefs(pool, schoolId, absent)) {
      const plan = planPupil(ctx, pupil, { date: longDate(date) });
      n += await insertPlanned(pool, { ctx, planned: plan.messages, createdBy: userId, dedupeBase: `absence:${date}` });
    }
    return n;
  } catch (e) {
    console.error('[messages] could not queue absence alerts', e);
    return 0;
  }
}

// ---------------------------------------------------------------- the worker
type Row = { id: string; school_id: string; channel: Channel; to_phone: string; body: string; template: string; wa_template: string | null; wa_params: string[] | null;
  segments: number; attempts: number; credits_charged: number; est_cost_tambala: number };

async function refund(c: Db, m: { id: string; school_id: string; credits_charged: number }) {
  if (m.credits_charged > 0) {
    await c.query(`INSERT INTO message_credit_ledger(school_id, amount, reason, message_id, note) VALUES ($1,$2,'refund',$3,'Message not delivered')`, [m.school_id, m.credits_charged, m.id]);
    await c.query('UPDATE messages SET credits_charged=0 WHERE id=$1', [m.id]);
  }
}

/**
 * One pass over the outbox. A message is claimed with SELECT ... FOR UPDATE SKIP LOCKED and marked "sending" before the provider is called, so two
 * workers (or two passes) can never send the same message. A message found stuck in "sending" is marked failed, never sent again on its own.
 * Credits are taken when a message is claimed (kept across retries, given back when it finally fails).
 */
export async function processQueue(opts: { limit?: number } = {}): Promise<{ sent: number; failed: number; retrying: number; skipped: number; waiting: number }> {
  const stat = { sent: 0, failed: 0, retrying: 0, skipped: 0, waiting: 0 };
  const at = now();
  const stale = (await pool.query(`SELECT id, school_id, credits_charged FROM messages WHERE status='sending' AND locked_at < $1`, [new Date(at.getTime() - STALE_SENDING_MS)])).rows;
  for (const m of stale) {
    await refund(pool, m);
    await pool.query(`UPDATE messages SET status='failed', error='Stopped while sending. Check your provider before trying again.' WHERE id=$1 AND status='sending'`, [m.id]);
    stat.failed++;
  }

  const claimed: Row[] = [];
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const rows = (await c.query(
      `SELECT m.*, COALESCE(ms.billing_mode,'included') AS billing_mode, COALESCE(ms.quiet_start,20) AS quiet_start, COALESCE(ms.quiet_end,6) AS quiet_end
       FROM messages m LEFT JOIN message_settings ms ON ms.school_id=m.school_id
       WHERE m.status='queued' AND m.next_attempt_at <= $1 ORDER BY m.created_at LIMIT $2 FOR UPDATE OF m SKIP LOCKED`, [at, opts.limit ?? 50])).rows;
    for (const m of rows) {
      if (inQuietHours(m, at)) { stat.waiting++; continue; }
      if (m.billing_mode === 'credits' && m.credits_charged === 0) {
        await c.query('SELECT 1 FROM message_settings WHERE school_id=$1 FOR UPDATE', [m.school_id]); // one school's credit checks go one at a time
        const need = creditsFor(m.channel, m.segments);
        if ((await creditBalance(c, m.school_id)) < need) {
          await c.query(`UPDATE messages SET status='skipped', error='Not enough message credit' WHERE id=$1`, [m.id]);
          stat.skipped++;
          continue;
        }
        await c.query(`INSERT INTO message_credit_ledger(school_id, amount, reason, message_id) VALUES ($1,$2,'send',$3)`, [m.school_id, -need, m.id]);
        m.credits_charged = need;
        await c.query('UPDATE messages SET credits_charged=$2 WHERE id=$1', [m.id, need]);
      }
      await c.query(`UPDATE messages SET status='sending', attempts=attempts+1, locked_at=$2 WHERE id=$1`, [m.id, at]);
      m.attempts += 1;
      claimed.push(m);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }

  for (const m of claimed) {
    let error = '';
    let res: Awaited<ReturnType<ReturnType<typeof providerFor>['send']>> | null = null;
    let driver = '';
    try {
      const p = providerFor(m.channel);
      driver = p.name;
      res = await p.send(m.to_phone, m.body, m.channel, m.channel === 'whatsapp' ? (m.wa_template ?? undefined) : m.template, m.wa_params ?? undefined);
      if (res.status === 'failed') error = res.error ?? 'The provider refused the message';
    } catch (e) {
      error = (e as Error).message || 'Sending failed';
    }
    if (!error && res) {
      await pool.query(`UPDATE messages SET status='sent', provider=$2, provider_id=$3, cost_tambala=$4, sent_at=$5, error=NULL WHERE id=$1`,
        [m.id, driver, res.providerId, res.costTambala ?? m.est_cost_tambala, now()]);
      stat.sent++;
    } else if (m.attempts >= MAX_ATTEMPTS) {
      await refund(pool, m);
      await pool.query(`UPDATE messages SET status='failed', provider=$2, error=$3 WHERE id=$1`, [m.id, driver || null, error.slice(0, 300)]);
      stat.failed++;
    } else {
      const wait = BACKOFF_SEC[m.attempts - 1] ?? 900;
      await pool.query(`UPDATE messages SET status='queued', provider=$2, error=$3, next_attempt_at=$4 WHERE id=$1`, [m.id, driver || null, error.slice(0, 300), new Date(nowMs() + wait * 1000)]);
      stat.retrying++;
    }
  }
  return stat;
}

let timer: NodeJS.Timeout | null = null;
/** Runs inside the API process. MESSAGES_WORKER=off turns it off (for example when a separate process does the sending). */
export function startMessageWorker(intervalMs = 15000) {
  if (timer || process.env.MESSAGES_WORKER === 'off') return;
  let busy = false;
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await processQueue(); } catch (e) { console.error('[messages] worker pass failed', (e as Error).message); } finally { busy = false; }
  }, intervalMs);
  timer.unref();
}
export const stopMessageWorker = () => { if (timer) clearInterval(timer); timer = null; };

/** Used by the retry button: a failed or skipped message goes back to the queue with a fresh set of attempts. */
export async function requeue(db: Db, schoolId: string, userId: string, id: string, campusId: string | null): Promise<boolean> {
  const r = await db.query(
    `UPDATE messages SET status='queued', attempts=0, error=NULL, next_attempt_at=$3 WHERE id=$1 AND school_id=$2 AND status IN ('failed','skipped')
       AND ($4::uuid IS NULL OR campus_id=$4) RETURNING id`, [id, schoolId, now(), campusId]);
  if (r.rowCount) await audit(db, schoolId, userId, 'message.retry', 'message', id);
  return !!r.rowCount;
}
