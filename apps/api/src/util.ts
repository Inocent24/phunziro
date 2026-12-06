import { config } from './config';
import { now } from './clock';

export function todayStr(d: Date = now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}
/** Digits only: "+265 999-000 111" -> "265999000111". */
export const normPhone = (s: string) => s.replace(/\D/g, '');
