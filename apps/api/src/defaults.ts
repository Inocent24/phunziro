import { Pool, PoolClient } from 'pg';
import { z } from 'zod';

type Db = Pool | PoolClient;

// STARTING VALUES. The school must check these against its own rules; every one can be edited in Settings.
export const DEFAULT_SCHEMES = [
  { key: 'primary', name: 'Primary', ranking_method: 'average_percent', bands: [
    [80, 'A', null, 'Excellent'], [70, 'B', null, 'Very good'], [60, 'C', null, 'Good'], [50, 'D', null, 'Average'], [0, 'F', null, 'Needs improvement']] },
  { key: 'jce', name: 'Junior secondary (JCE, Forms 1-2)', ranking_method: 'average_percent', bands: [
    [75, 'A', null, 'Distinction'], [60, 'B', null, 'Credit'], [50, 'C', null, 'Credit'], [40, 'D', null, 'Pass'], [0, 'F', null, 'Fail']] },
  { key: 'msce', name: 'Senior secondary (MSCE, Forms 3-4)', ranking_method: 'best_six_points', bands: [
    [75, '1', 1, 'Distinction'], [70, '2', 2, 'Distinction'], [65, '3', 3, 'Credit'], [60, '4', 4, 'Credit'], [55, '5', 5, 'Credit'],
    [50, '6', 6, 'Credit'], [45, '7', 7, 'Pass'], [40, '8', 8, 'Pass'], [0, '9', 9, 'Fail']] },
  { key: 'letters', name: 'Letter grades (IGCSE / A-level style)', ranking_method: 'average_percent', bands: [
    [90, 'A*', null, 'Outstanding'], [80, 'A', null, 'Excellent'], [70, 'B', null, 'Good'], [60, 'C', null, 'Satisfactory'], [50, 'D', null, 'Pass'], [40, 'E', null, 'Weak'], [0, 'U', null, 'Ungraded']] },
] as const;

/** A logo may only come from this site or be embedded: a link to another site would tell it who opens every report card. */
export const isSafeLogo = (v: string) =>
  v === '' || (/^\/(?![\/\\])[^\s\\]*$/.test(v) && !v.includes('..')) || /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(v);

export const templateConfig = z.object({
  header: z.object({
    school_name: z.string().trim().max(120).default(''),
    motto: z.string().trim().max(160).default(''),
    address: z.string().trim().max(200).default(''),
    logo_url: z.string().trim().max(300).default('').refine(isSafeLogo, 'The logo must be a file on this site (starting with /) or an uploaded image (data:image/...); other web addresses are not allowed'),
    title: z.string().trim().max(80).default('Report card'),
  }),
  columns: z.object({ marks: z.boolean(), grade: z.boolean(), points: z.boolean(), subject_position: z.boolean(), teacher: z.boolean(), remark: z.boolean() }),
  overall: z.object({ average: z.boolean(), points: z.boolean(), position: z.boolean(), attendance: z.boolean(), change: z.boolean() }),
  comments: z.object({ class_teacher: z.boolean(), head: z.boolean() }),
  signatures: z.array(z.string().trim().min(1).max(60)).max(4),
  show_next_term: z.boolean(),
  show_fee_balance: z.boolean(),
  footer: z.string().trim().max(200).default(''),
});
export type TemplateConfig = z.infer<typeof templateConfig>;

const base = (over: Partial<TemplateConfig> & { columns: TemplateConfig['columns']; overall: TemplateConfig['overall'] }): TemplateConfig => ({
  header: { school_name: '', motto: '', address: '', logo_url: '', title: 'Report card' },
  comments: { class_teacher: true, head: true },
  signatures: ['Class teacher', 'Head teacher', 'Parent or guardian'],
  show_next_term: true, show_fee_balance: false, footer: '',
  ...over,
});
export const DEFAULT_TEMPLATES: { key: string; name: string; config: TemplateConfig }[] = [
  { key: 'primary', name: 'Primary', config: base({
    columns: { marks: true, grade: true, points: false, subject_position: false, teacher: false, remark: true },
    overall: { average: true, points: false, position: true, attendance: true, change: false } }) },
  { key: 'jce', name: 'Junior secondary', config: base({
    columns: { marks: true, grade: true, points: false, subject_position: true, teacher: true, remark: true },
    overall: { average: true, points: false, position: true, attendance: true, change: true } }) },
  { key: 'msce', name: 'Senior secondary', config: base({
    columns: { marks: true, grade: true, points: true, subject_position: true, teacher: true, remark: false },
    overall: { average: true, points: true, position: true, attendance: true, change: true }, show_fee_balance: true }) },
];

/** Adds the starting grading schemes and report templates when the school has none, and fills in classes that have no choice yet. Safe to run again. */
export async function ensureDefaults(db: Db, schoolId: string) {
  const schemes = new Map<string, string>();
  // The starting schemes are added when missing, unless the school already made its own (a scheme with a name that is not one of ours).
  const ownNames = DEFAULT_SCHEMES.map((x) => x.name);
  const hadSchemes = (await db.query('SELECT 1 FROM grading_schemes WHERE school_id=$1 AND NOT (name = ANY($2::text[])) LIMIT 1', [schoolId, ownNames])).rowCount;
  for (const s of DEFAULT_SCHEMES) {
    const ex = (await db.query('SELECT id FROM grading_schemes WHERE school_id=$1 AND name=$2', [schoolId, s.name])).rows[0];
    if (ex) { schemes.set(s.key, ex.id); continue; }
    if (hadSchemes) continue; // the school already made its own; do not add ours back
    const id = (await db.query('INSERT INTO grading_schemes(school_id, name, ranking_method) VALUES ($1,$2,$3) RETURNING id', [schoolId, s.name, s.ranking_method])).rows[0].id;
    for (const [min, grade, points, remark] of s.bands) {
      await db.query('INSERT INTO grade_bands(scheme_id, min_percent, grade, points, remark) VALUES ($1,$2,$3,$4,$5)', [id, min, grade, points, remark]);
    }
    schemes.set(s.key, id);
  }
  const templates = new Map<string, string>();
  const hadTemplates = (await db.query('SELECT 1 FROM report_templates WHERE school_id=$1 LIMIT 1', [schoolId])).rowCount;
  for (const t of DEFAULT_TEMPLATES) {
    const ex = (await db.query('SELECT id FROM report_templates WHERE school_id=$1 AND name=$2', [schoolId, t.name])).rows[0];
    if (ex) { templates.set(t.key, ex.id); continue; }
    if (hadTemplates) continue;
    templates.set(t.key, (await db.query('INSERT INTO report_templates(school_id, name, config) VALUES ($1,$2,$3) RETURNING id', [schoolId, t.name, JSON.stringify(t.config)])).rows[0].id);
  }
  // Classes are school-defined, so nothing here depends on a class name or on how many classes there are.
  // Only primary-level classes get a starting choice. Secondary classes are chosen by the owner in Settings (the demo seed does it for its own classes).
  await db.query(
    `UPDATE classes SET grading_scheme_id = COALESCE(grading_scheme_id, $2), report_template_id = COALESCE(report_template_id, $3)
     WHERE school_id=$1 AND level='primary' AND (grading_scheme_id IS NULL OR report_template_id IS NULL)`,
    [schoolId, schemes.get('primary') ?? null, templates.get('primary') ?? null]);
}
