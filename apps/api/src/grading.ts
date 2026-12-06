// Pure grading and ranking rules. No database in here, so every rule can be tested on its own.

export type Band = { min_percent: number; grade: string; points: number | null; remark: string | null };
export type RankingMethod = 'average_percent' | 'best_six_points';

export const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** The band a percentage falls in: the highest band whose minimum it reaches. 74.99 is not 75. */
export function gradeFor(bands: Band[], percent: number): Band | null {
  const sorted = [...bands].sort((a, b) => b.min_percent - a.min_percent);
  for (const b of sorted) if (percent >= b.min_percent) return b;
  return null;
}

/**
 * Term result for one subject: the weighted percentage over the assessments the pupil has a mark for.
 * Blank marks are left out and the weights of the rest are renormalised, so missing a test does not count as zero.
 * Returns null when there is no mark at all.
 */
export function subjectPercent(entries: { score: number | null; max: number; weight: number }[]): number | null {
  let num = 0, den = 0;
  for (const e of entries) {
    if (e.score === null || e.score === undefined) continue;
    num += (e.score / e.max) * e.weight;
    den += e.weight;
  }
  return den > 0 ? (num / den) * 100 : null;
}

/** Competition ranking: 1, 2, 2, 4. `cmp` orders best first; items that compare equal share a position. */
export function competitionRanks<T>(items: T[], cmp: (a: T, b: T) => number): number[] {
  const idx = items.map((_, i) => i).sort((a, b) => cmp(items[a], items[b]));
  const pos = new Array<number>(items.length);
  idx.forEach((i, k) => {
    pos[i] = k > 0 && cmp(items[idx[k - 1]], items[i]) === 0 ? pos[idx[k - 1]] : k + 1;
  });
  return pos;
}

export type PupilSubjects = { id: string; subjects: { subject_id: string; percent: number; points: number | null }[] };
export type Ranked = { id: string; average: number | null; total: number | null; points: number | null; position: number | null };

/**
 * Overall result and class position for each pupil.
 * average_percent: the mean of the subject percentages, higher is better.
 * best_six_points: the sum of the best N subject points (N = best_n, 6 for MSCE), lower is better. The compulsory subject
 *   (for example English) must be one of the N. A tie is broken by the higher average percentage.
 * A pupil who cannot be ranked (no marks, fewer than N subjects, or no result in the compulsory subject) gets position null.
 */
export function rankPupils(
  pupils: PupilSubjects[], method: RankingMethod, opts: { bestN?: number; compulsorySubjectId?: string | null } = {},
): Ranked[] {
  const bestN = opts.bestN ?? 6;
  const rows = pupils.map((p) => {
    const n = p.subjects.length;
    const total = p.subjects.reduce((s, x) => s + x.percent, 0);
    const average = n ? total / n : null;
    let points: number | null = null;
    let rankable = n > 0;
    if (method === 'best_six_points') {
      const withPts = p.subjects.filter((s) => s.points !== null);
      const must = opts.compulsorySubjectId ? withPts.find((s) => s.subject_id === opts.compulsorySubjectId) : undefined;
      if (opts.compulsorySubjectId && !must) rankable = false;
      if (withPts.length < bestN) rankable = false;
      if (rankable) {
        const rest = withPts.filter((s) => s !== must).map((s) => s.points as number).sort((a, b) => a - b);
        const chosen = must ? [must.points as number, ...rest.slice(0, bestN - 1)] : rest.slice(0, bestN);
        points = chosen.reduce((s, x) => s + x, 0);
      }
    }
    return { id: p.id, average: average === null ? null : round1(average), avgExact: average, total: n ? round1(total) : null, points, rankable };
  });
  const ranked = rows.filter((r) => r.rankable);
  const cmp = method === 'best_six_points'
    ? (a: typeof rows[0], b: typeof rows[0]) => (a.points! - b.points!) || (round2(b.avgExact!) - round2(a.avgExact!))
    : (a: typeof rows[0], b: typeof rows[0]) => round2(b.avgExact!) - round2(a.avgExact!);
  const pos = competitionRanks(ranked, cmp);
  const posOf = new Map(ranked.map((r, i) => [r.id, pos[i]]));
  return rows.map((r) => ({ id: r.id, average: r.average, total: r.total, points: r.points, position: posOf.get(r.id) ?? null }));
}

/** Attendance percentage: present and late count as attended; absent and excused do not. */
export function attendancePercent(c: { present: number; late: number; absent: number; excused: number }): number | null {
  const total = c.present + c.late + c.absent + c.excused;
  return total ? round1(((c.present + c.late) / total) * 100) : null;
}

export const initials = (name: string) =>
  name.replace(/^(demo|mr|mrs|ms|miss|dr)\.?\s+/i, '').split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase()).slice(0, 3).join('');
