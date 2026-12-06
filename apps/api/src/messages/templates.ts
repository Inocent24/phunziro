import { Pool, PoolClient } from 'pg';

export const TEMPLATE_KEYS = ['fee_reminder', 'payment_receipt', 'absence_alert', 'results_ready', 'general_notice'] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export const TEMPLATE_LABEL: Record<TemplateKey, string> = {
  fee_reminder: 'Fee balance reminder', payment_receipt: 'Payment receipt', absence_alert: 'Absence alert',
  results_ready: 'Results ready', general_notice: 'General notice',
};

/** Short, plain, GSM-7 only (no curly quotes), so most fit in one SMS. */
export const DEFAULT_TEMPLATES: Record<TemplateKey, string> = {
  fee_reminder: '{school_name}: {pupil_first_name} ({class}) owes {balance} for fees. {instalment} Pay with admission no {admission_no}.',
  payment_receipt: '{school_name}: received {amount} for {pupil_first_name} on {date}. Receipt {receipt_no}. Balance {balance}. Thank you.',
  absence_alert: '{school_name}: {pupil_first_name} ({class}) was absent from school today, {date}. Please contact the school if this is a surprise.',
  results_ready: '{school_name}: {pupil_first_name} {class} {term} results are ready. Average {average}, position {position}.{points}',
  general_notice: '{school_name}: {notice}',
};

export const PLACEHOLDERS = [
  'pupil_first_name', 'school_name', 'balance', 'amount', 'receipt_no', 'date', 'average', 'position', 'class', 'term', 'admission_no',
  'points', 'instalment', 'notice',
] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];
export const PLACEHOLDER_HELP: Record<Placeholder, string> = {
  pupil_first_name: "The pupil's first name", school_name: 'The school name', balance: 'Fee balance, for example MK 45,000', amount: 'Amount paid, for example MK 20,000',
  receipt_no: 'Receipt number', date: 'Date, for example 6 Dec 2026', average: 'Term average, for example 72.5%', position: 'Position, for example 3 of 40',
  class: 'Class and stream, for example Form 2 A', term: 'Term, for example Term 2', admission_no: 'Admission number (the payment reference)',
  points: 'Points when the class is graded by points, otherwise empty', instalment: 'Next instalment, for example Instalment 2 of 3 due 15 Feb. Empty when the school has no plan',
  notice: 'The text of a general notice',
};

/** Example values for the live preview. Invented. */
export const SAMPLE_VARS: Record<Placeholder, string> = {
  pupil_first_name: 'Chikondi', school_name: 'Demo Academy', balance: 'MK 45,000', amount: 'MK 20,000', receipt_no: 'DA-000123', date: '6 Dec 2026',
  average: '72.5%', position: '3 of 40', class: 'Form 2 A', term: 'Term 2', admission_no: '1001', points: ' Points 14.', instalment: 'Instalment 2 of 3 due 15 Feb.',
  notice: 'School closes on Friday 12 December.',
};

const PH_RE = /\{([a-z_]+)\}/g;
export const placeholdersIn = (body: string): string[] => [...body.matchAll(PH_RE)].map((m) => m[1]);
export const unknownPlaceholders = (body: string) => [...new Set(placeholdersIn(body).filter((p) => !(PLACEHOLDERS as readonly string[]).includes(p)))];

/**
 * Fills the placeholders in one pass (a value that itself contains "{x}" is never expanded again), then tidies the spaces an empty value leaves.
 */
export function renderTemplate(body: string, vars: Partial<Record<Placeholder, string>>): string {
  const out = body.replace(PH_RE, (whole, k: string) => ((PLACEHOLDERS as readonly string[]).includes(k) ? (vars[k as Placeholder] ?? '') : whole));
  return out.replace(/[ \t]{2,}/g, ' ').replace(/ +([.,;!?])/g, '$1').replace(/^\s+|\s+$/g, '');
}

type Db = Pool | PoolClient;
export async function loadTemplate(db: Db, schoolId: string, key: TemplateKey): Promise<{ body: string; whatsapp_template: string | null; is_default: boolean }> {
  const r = (await db.query('SELECT body, whatsapp_template FROM message_templates WHERE school_id=$1 AND name=$2', [schoolId, key])).rows[0];
  return r ? { body: r.body, whatsapp_template: r.whatsapp_template, is_default: false } : { body: DEFAULT_TEMPLATES[key], whatsapp_template: null, is_default: true };
}
