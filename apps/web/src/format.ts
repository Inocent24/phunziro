/** Whole kwacha, e.g. "MK 45,000". Negative amounts keep their sign: "-MK 5,000". */
export const mk = (n: number) => `${n < 0 ? '-' : ''}MK ${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
export const METHODS = ['cash', 'bank', 'airtel_money', 'tnm_mpamba'] as const;
const METHOD_LABEL: Record<string, string> = { cash: 'Cash', bank: 'Bank', airtel_money: 'Airtel Money', tnm_mpamba: 'TNM Mpamba' };
export const methodLabel = (m: string) => METHOD_LABEL[m] ?? m;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(s?: string | null) {
  if (!s) return '';
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return `${d} ${MON[m - 1]} ${y}`;
}
export const fullName = (p: { first_name: string; last_name: string }) => `${p.first_name} ${p.last_name}`;
export const ROLE_LABEL: Record<string, string> = { owner: 'Owner', head: 'Head teacher', bursar: 'Bursar', teacher: 'Teacher' };
export const STATUS_LABEL: Record<string, string> = { active: 'Active', left: 'Left', transferred: 'Transferred', graduated: 'Graduated' };
export const todayLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Blantyre' }).format(new Date());
/** "6 Dec" */
export function fmtShort(s: string) {
  const [, m, d] = s.slice(0, 10).split('-').map(Number);
  return `${d} ${MON[m - 1]}`;
}

/** 'Class' -> 'Classes', 'Form' -> 'Forms', 'Semester' -> 'Semesters' */
export const plural = (w: string) => (/(s|x|ch|sh)$/i.test(w) ? `${w}es` : `${w}s`);
