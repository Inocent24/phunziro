import { Pool, PoolClient } from 'pg';
import { attendancePercent, Band, competitionRanks, gradeFor, rankPupils, RankingMethod, round1, subjectPercent, initials } from './grading';
import { HttpError } from './util';

type Db = Pool | PoolClient;
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

/**
 * Term result per pupil and subject (percent, 1 decimal). Nothing is stored. With a streamId only the marks of tests set for that stream
 * count (a mark belongs to the stream of its assessment), so a pupil who moved mid-term never mixes two classes on one sheet.
 * Without a streamId (a pupil's own history) marks from every stream count.
 */
export async function termSubjectResults(db: Db, schoolId: string, termId: string, pupilIds: string[], streamId: string | null = null) {
  const out = new Map<string, Map<string, number>>();
  if (!pupilIds.length) return out;
  const rows = (await db.query(
    `SELECT m.pupil_id, ss.subject_id, m.score::float AS score, a.max_mark::float AS max, a.weight::float AS weight
     FROM marks m JOIN assessments a ON a.id=m.assessment_id JOIN stream_subjects ss ON ss.id=a.stream_subject_id
     WHERE a.term_id=$1 AND a.school_id=$2 AND m.pupil_id = ANY($3::uuid[]) AND ($4::uuid IS NULL OR ss.stream_id=$4)`, [termId, schoolId, pupilIds, streamId])).rows;
  const groups = new Map<string, { score: number | null; max: number; weight: number }[]>();
  for (const r of rows) {
    const k = `${r.pupil_id}|${r.subject_id}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push({ score: r.score, max: r.max, weight: r.weight });
  }
  for (const [k, entries] of groups) {
    const pct = subjectPercent(entries);
    if (pct === null) continue;
    const [pid, sid] = k.split('|');
    if (!out.has(pid)) out.set(pid, new Map());
    out.get(pid)!.set(sid, round1(pct));
  }
  return out;
}

export async function previousTerm(db: Db, schoolId: string, termId: string) {
  return (await db.query(
    `SELECT t.id, t.number, t.start_date, t.end_date, y.name AS year_name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id
     WHERE t.school_id=$1 AND t.start_date < (SELECT start_date FROM terms WHERE id=$2) ORDER BY t.start_date DESC LIMIT 1`, [schoolId, termId])).rows[0] ?? null;
}
export async function nextTerm(db: Db, schoolId: string, termId: string) {
  return (await db.query(
    `SELECT t.id, t.number, t.start_date, t.end_date FROM terms t
     WHERE t.school_id=$1 AND t.start_date > (SELECT start_date FROM terms WHERE id=$2) ORDER BY t.start_date LIMIT 1`, [schoolId, termId])).rows[0] ?? null;
}

export type AttCounts = { present: number; late: number; absent: number; excused: number; percent: number | null };
export async function attendanceCounts(db: Db, pupilIds: string[], start: string, end: string) {
  const out = new Map<string, AttCounts>();
  if (!pupilIds.length) return out;
  const rows = (await db.query(
    `SELECT pupil_id, status, COUNT(*)::int AS n FROM attendance WHERE pupil_id = ANY($1::uuid[]) AND date BETWEEN $2 AND $3 GROUP BY pupil_id, status`,
    [pupilIds, start, end])).rows;
  for (const r of rows) {
    if (!out.has(r.pupil_id)) out.set(r.pupil_id, { present: 0, late: 0, absent: 0, excused: 0, percent: null });
    (out.get(r.pupil_id) as any)[r.status] = r.n;
  }
  for (const c of out.values()) c.percent = attendancePercent(c);
  return out;
}

export async function schemeFor(db: Db, schemeId: string | null) {
  if (!schemeId) return null;
  const s = (await db.query('SELECT id, name, ranking_method, best_n, compulsory_subject_id FROM grading_schemes WHERE id=$1', [schemeId])).rows[0];
  if (!s) return null;
  const bands: Band[] = (await db.query('SELECT min_percent::float AS min_percent, grade, points, remark FROM grade_bands WHERE scheme_id=$1 ORDER BY min_percent DESC', [schemeId])).rows;
  return { ...s, bands, points_based: bands.length > 0 && bands.every((b) => b.points !== null) } as {
    id: string; name: string; ranking_method: RankingMethod; best_n: number; compulsory_subject_id: string | null; bands: Band[]; points_based: boolean };
}

export type SheetPupil = {
  id: string; admission_no: string; name: string; status: string;
  subjects: Record<string, { percent: number; grade: string | null; points: number | null; remark: string | null; position: number }>;
  total: number | null; average: number | null; points: number | null; position: number | null;
  prev_average: number | null; change: number | null; attendance: AttCounts | null;
};

/** The results sheet for one stream and term: pupils x subjects, overall result, positions, means, and the change since the previous term. */
export async function buildSheet(db: Db, schoolId: string, streamId: string, termId: string) {
  const stream = (await db.query(
    `SELECT s.id, s.name, s.class_id, s.campus_id, s.class_teacher_id, c.name AS class_name, c.grading_scheme_id, c.report_template_id, cp.name AS campus_name
     FROM streams s JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=s.campus_id WHERE s.id=$1 AND s.school_id=$2`, [streamId, schoolId])).rows[0];
  if (!stream) throw new HttpError(404, 'Class not found');
  const term = (await db.query('SELECT t.id, t.number, t.start_date, t.end_date, y.name AS year_name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id WHERE t.id=$1 AND t.school_id=$2', [termId, schoolId])).rows[0];
  if (!term) throw new HttpError(404, 'Term not found');
  const prev = await previousTerm(db, schoolId, termId);
  const scheme = await schemeFor(db, stream.grading_scheme_id);

  const pupils = (await db.query(
    `SELECT p.id, p.admission_no, p.first_name, p.last_name, p.status FROM pupils p
     WHERE p.school_id=$1 AND EXISTS (SELECT 1 FROM pupil_stream_history h WHERE h.pupil_id=p.id AND h.stream_id=$2 AND h.started_on <= $4 AND (h.ended_on IS NULL OR h.ended_on >= $3))
       AND (p.status='active' OR EXISTS (SELECT 1 FROM marks m JOIN assessments a ON a.id=m.assessment_id WHERE m.pupil_id=p.id AND a.term_id=$5 AND m.score IS NOT NULL))
     ORDER BY p.last_name, p.first_name`, [schoolId, streamId, term.start_date, term.end_date, termId])).rows;
  const ids = pupils.map((p) => p.id);
  const results = await termSubjectResults(db, schoolId, termId, ids, streamId);
  const prevResults = prev ? await termSubjectResults(db, schoolId, prev.id, ids, streamId) : new Map<string, Map<string, number>>();
  const att = await attendanceCounts(db, ids, term.start_date, term.end_date);

  const subjectRows = (await db.query(
    `SELECT sb.id, sb.name, sb.code, u.full_name AS teacher_name FROM stream_subjects ss JOIN subjects sb ON sb.id=ss.subject_id LEFT JOIN users u ON u.id=ss.teacher_id
     WHERE ss.stream_id=$1 ORDER BY sb.sort_order, sb.name`, [streamId])).rows;
  const subjectIds = subjectRows.filter((s) => ids.some((id) => results.get(id)?.has(s.id))).map((s) => s.id);
  const subjectSet = new Set(subjectIds);

  const method: RankingMethod = scheme?.ranking_method ?? 'average_percent';
  const ranking = rankPupils(ids.map((id) => ({
    id,
    subjects: [...(results.get(id) ?? new Map())].filter(([sid]) => subjectSet.has(sid)).map(([sid, percent]) => ({
      subject_id: sid, percent, points: scheme ? (gradeFor(scheme.bands, percent)?.points ?? null) : null })),
  })), method, { bestN: scheme?.best_n ?? 6, compulsorySubjectId: scheme?.compulsory_subject_id ?? null });
  const rankOf = new Map(ranking.map((r) => [r.id, r]));

  // position in each subject
  const subjPos = new Map<string, number>();
  for (const sid of subjectIds) {
    const have = ids.filter((id) => results.get(id)?.has(sid));
    const pos = competitionRanks(have, (a, b) => (results.get(b)!.get(sid)!) - (results.get(a)!.get(sid)!));
    have.forEach((id, i) => subjPos.set(`${id}|${sid}`, pos[i]));
  }

  const sheetPupils: SheetPupil[] = pupils.map((p) => {
    const r = rankOf.get(p.id)!;
    const subjects: SheetPupil['subjects'] = {};
    for (const sid of subjectIds) {
      const percent = results.get(p.id)?.get(sid);
      if (percent === undefined) continue;
      const band = scheme ? gradeFor(scheme.bands, percent) : null;
      subjects[sid] = { percent, grade: band?.grade ?? null, points: band?.points ?? null, remark: band?.remark ?? null, position: subjPos.get(`${p.id}|${sid}`)! };
    }
    const prevAvgRaw = mean([...(prevResults.get(p.id) ?? new Map()).values()]);
    const prev_average = prevAvgRaw === null ? null : round1(prevAvgRaw);
    return {
      id: p.id, admission_no: p.admission_no, name: `${p.first_name} ${p.last_name}`, status: p.status, subjects,
      total: r.total, average: r.average, points: r.points, position: r.position,
      prev_average, change: r.average !== null && prev_average !== null ? round1(r.average - prev_average) : null, attendance: att.get(p.id) ?? null,
    };
  });

  const subjects = subjectRows.filter((s) => subjectSet.has(s.id)).map((s) => {
    const cur = ids.map((id) => results.get(id)?.get(s.id)).filter((x): x is number => x !== undefined);
    const before = ids.filter((id) => results.get(id)?.has(s.id)).map((id) => prevResults.get(id)?.get(s.id)).filter((x): x is number => x !== undefined);
    const m = mean(cur), pm = mean(before);
    return { id: s.id, name: s.name, code: s.code, teacher_name: s.teacher_name, teacher_initials: s.teacher_name ? initials(s.teacher_name) : '',
      mean: m === null ? null : round1(m), prev_mean: pm === null ? null : round1(pm), change: m !== null && pm !== null ? round1(m - pm) : null, count: cur.length };
  });
  const avgs = sheetPupils.map((p) => p.average).filter((x): x is number => x !== null);
  const pavgs = sheetPupils.map((p) => p.prev_average).filter((x): x is number => x !== null);
  const cm = mean(avgs), pcm = mean(pavgs);
  return {
    stream: { id: stream.id, name: stream.name, class_id: stream.class_id, class_name: stream.class_name, campus_id: stream.campus_id, campus_name: stream.campus_name,
      class_teacher_id: stream.class_teacher_id, report_template_id: stream.report_template_id },
    term, prev_term: prev, scheme, subjects, pupils: sheetPupils,
    class_mean: cm === null ? null : round1(cm), prev_class_mean: pcm === null ? null : round1(pcm),
    class_change: cm !== null && pcm !== null ? round1(cm - pcm) : null,
    ranked: sheetPupils.filter((p) => p.position !== null).length,
  };
}
export type Sheet = Awaited<ReturnType<typeof buildSheet>>;
