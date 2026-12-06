// Maps PostgreSQL error codes to safe client responses (never leaks SQL, table or column names).
const PG_ERRORS: Record<string, [number, string]> = {
  '23505': [409, 'That record already exists'],
  '23503': [400, 'A related record was not found'],
  '23514': [400, 'A value is not allowed'],
  '22003': [400, 'A number is out of range'],
  '22P02': [400, 'Invalid value'],
};

export function pgErrorResponse(err: unknown): { status: number; error: string } | null {
  const e = err as { code?: unknown; message?: unknown };
  if (typeof e?.code !== 'string') return null;
  const m = PG_ERRORS[e.code];
  return m ? { status: m[0], error: m[1] } : null;
}
