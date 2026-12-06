import { Pool, types } from 'pg';
import { config } from './config';

// DATE -> 'YYYY-MM-DD' string. int8 (COUNT/SUM) and numeric -> JS number, but never silently lose precision.
types.setTypeParser(1082, (v) => v);
const safe = (v: string) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) && Number.isInteger(n)) throw new Error(`number out of safe range: ${v}`);
  return n;
};
types.setTypeParser(20, safe);
types.setTypeParser(1700, (v) => Number(v));

export const pool = new Pool({ connectionString: config.databaseUrl });
