import { describe, expect, it } from 'vitest';
import { attendancePercent, Band, competitionRanks, gradeFor, rankPupils, subjectPercent } from '../src/grading';
import { DEFAULT_SCHEMES } from '../src/defaults';

const bands = (key: string): Band[] => DEFAULT_SCHEMES.find((s) => s.key === key)!.bands.map(([min_percent, grade, points, remark]) => ({ min_percent, grade, points, remark }));

describe('grade bands', () => {
  it('MSCE: 74.99 is a 2 and 75 is a 1', () => {
    expect(gradeFor(bands('msce'), 74.99)!.grade).toBe('2');
    expect(gradeFor(bands('msce'), 75)!.grade).toBe('1');
    expect(gradeFor(bands('msce'), 74.99)!.points).toBe(2);
  });
  it('MSCE edges: 40 is an 8, 39.99 is a 9, 0 is a 9, 100 is a 1', () => {
    expect(gradeFor(bands('msce'), 40)!.grade).toBe('8');
    expect(gradeFor(bands('msce'), 39.99)!.grade).toBe('9');
    expect(gradeFor(bands('msce'), 0)!.grade).toBe('9');
    expect(gradeFor(bands('msce'), 100)!.grade).toBe('1');
  });
  it('JCE and primary edges', () => {
    expect(gradeFor(bands('jce'), 59.9)!.grade).toBe('C');
    expect(gradeFor(bands('jce'), 60)!.grade).toBe('B');
    expect(gradeFor(bands('jce'), 74.99)!.grade).toBe('B');
    expect(gradeFor(bands('primary'), 80)!.grade).toBe('A');
    expect(gradeFor(bands('primary'), 79.99)!.grade).toBe('B');
    expect(gradeFor(bands('primary'), 49.99)!.grade).toBe('F');
  });
  it('a school can change the bands and the lookup follows', () => {
    const custom: Band[] = [{ min_percent: 90, grade: 'A+', points: null, remark: null }, { min_percent: 0, grade: 'B', points: null, remark: null }];
    expect(gradeFor(custom, 89.9)!.grade).toBe('B');
    expect(gradeFor(custom, 90)!.grade).toBe('A+');
  });
});

describe('letter grades (IGCSE / A-level style)', () => {
  it('edges: 90 is A*, 89.99 is A, 40 is E, 39.99 is U', () => {
    expect(gradeFor(bands('letters'), 90)!.grade).toBe('A*');
    expect(gradeFor(bands('letters'), 89.99)!.grade).toBe('A');
    expect(gradeFor(bands('letters'), 40)!.grade).toBe('E');
    expect(gradeFor(bands('letters'), 39.99)!.grade).toBe('U');
    expect(gradeFor(bands('letters'), 0)!.grade).toBe('U');
  });
});

describe('weighted subject result', () => {
  it('weights the tests and the exam', () => {
    // 15/20 (w20) = 75, 20/30 (w20) = 66.67, 60/100 (w60) = 60 -> 15 + 13.33 + 36 = 64.33
    const p = subjectPercent([{ score: 15, max: 20, weight: 20 }, { score: 20, max: 30, weight: 20 }, { score: 60, max: 100, weight: 60 }])!;
    expect(p).toBeCloseTo(64.333, 2);
  });
  it('a blank mark is ignored and the weights are renormalised, not counted as zero', () => {
    // exam missed: only the two tests count, weights 20 and 20 -> mean of 75 and 66.67
    const p = subjectPercent([{ score: 15, max: 20, weight: 20 }, { score: 20, max: 30, weight: 20 }, { score: null, max: 100, weight: 60 }])!;
    expect(p).toBeCloseTo(70.833, 2);
    expect(subjectPercent([{ score: null, max: 20, weight: 20 }])).toBeNull();
    expect(subjectPercent([{ score: 0, max: 20, weight: 20 }])).toBe(0); // a real zero is a zero
  });
});

describe('positions', () => {
  it('ties share a position and the next one skips: 1, 2, 2, 4', () => {
    expect(competitionRanks([90, 80, 80, 70], (a, b) => b - a)).toEqual([1, 2, 2, 4]);
    expect(competitionRanks([70, 80, 90, 80], (a, b) => b - a)).toEqual([4, 2, 1, 2]);
  });
  it('average_percent: higher average is better', () => {
    const r = rankPupils([
      { id: 'a', subjects: [{ subject_id: 'e', percent: 80, points: null }, { subject_id: 'm', percent: 60, points: null }] },
      { id: 'b', subjects: [{ subject_id: 'e', percent: 90, points: null }, { subject_id: 'm', percent: 70, points: null }] },
      { id: 'c', subjects: [{ subject_id: 'e', percent: 85, points: null }, { subject_id: 'm', percent: 65, points: null }] },
      { id: 'd', subjects: [{ subject_id: 'e', percent: 80, points: null }, { subject_id: 'm', percent: 60, points: null }] },
      { id: 'n', subjects: [] },
    ], 'average_percent');
    const pos = Object.fromEntries(r.map((x) => [x.id, x.position]));
    expect(pos).toEqual({ b: 1, c: 2, a: 3, d: 3, n: null });
    expect(r.find((x) => x.id === 'a')!.average).toBe(70);
  });
  const subj = (pts: number[], pcts: number[] = []) => pts.map((p, i) => ({ subject_id: `s${i}`, percent: pcts[i] ?? 100 - p * 5, points: p }));
  it('best_six_points: the sum of the best 6, lower is better', () => {
    const r = rankPupils([
      { id: 'a', subjects: subj([1, 1, 1, 1, 1, 1, 9, 9]) },      // best six = 6
      { id: 'b', subjects: subj([2, 2, 2, 2, 2, 2, 2, 2]) },      // 12
      { id: 'c', subjects: subj([1, 2, 3, 4, 5, 6, 9, 9]) },      // 21
    ], 'best_six_points');
    expect(r.map((x) => [x.id, x.points, x.position])).toEqual([['a', 6, 1], ['b', 12, 2], ['c', 21, 3]]);
  });
  it('best_six_points: the compulsory subject must be among the six, even if it is a poor one', () => {
    // pupil a: English (s0) is a 9; without the rule best six = 1*6 = 6. With English compulsory: 9 + five 1s = 14.
    const a = { id: 'a', subjects: [{ subject_id: 'eng', percent: 30, points: 9 }, ...[1, 2, 3, 4, 5, 6].map((i) => ({ subject_id: `s${i}`, percent: 90, points: 1 }))] };
    const b = { id: 'b', subjects: [{ subject_id: 'eng', percent: 60, points: 4 }, ...[1, 2, 3, 4, 5, 6].map((i) => ({ subject_id: `s${i}`, percent: 60, points: 4 }))] }; // 4*6 = 24
    const withRule = rankPupils([a, b], 'best_six_points', { compulsorySubjectId: 'eng' });
    expect(withRule.find((x) => x.id === 'a')!.points).toBe(14);
    expect(withRule.find((x) => x.id === 'b')!.points).toBe(24);
    const without = rankPupils([a, b], 'best_six_points');
    expect(without.find((x) => x.id === 'a')!.points).toBe(6);
  });
  it('best_six_points: a tie on points is broken by average percent; a full tie shares the position', () => {
    const mk = (id: string, pct: number) => ({ id, subjects: [1, 2, 3, 4, 5, 6].map((i) => ({ subject_id: `s${i}`, percent: pct, points: 2 })) });
    const r = rankPupils([mk('a', 70), mk('b', 80), mk('c', 70)], 'best_six_points');
    expect(Object.fromEntries(r.map((x) => [x.id, x.position]))).toEqual({ b: 1, a: 2, c: 2 });
  });
  it('best_six_points: fewer than six subjects, or no compulsory subject, means no position', () => {
    const r = rankPupils([{ id: 'a', subjects: subj([1, 1, 1]) }, { id: 'b', subjects: subj([1, 1, 1, 1, 1, 1]) }], 'best_six_points');
    expect(r.map((x) => x.position)).toEqual([null, 1]);
    const r2 = rankPupils([{ id: 'b', subjects: subj([1, 1, 1, 1, 1, 1]) }], 'best_six_points', { compulsorySubjectId: 'eng' });
    expect(r2[0].position).toBeNull();
  });
});

describe('attendance percent', () => {
  it('present and late count as attended; absent and excused do not', () => {
    expect(attendancePercent({ present: 12, late: 1, absent: 1, excused: 1 })).toBe(86.7);
    expect(attendancePercent({ present: 0, late: 0, absent: 0, excused: 0 })).toBeNull();
  });
});
