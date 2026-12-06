// Tests must only ever touch the dedicated test database on this machine.
export function assertTestDb(url: string | undefined): string {
  if (!url) throw new Error('TEST_DATABASE_URL is not set');
  let u: URL;
  try { u = new URL(url); } catch { throw new Error('TEST_DATABASE_URL is not a valid URL'); }
  if (u.pathname !== '/centalis_school_test') throw new Error('refusing to run tests: database must be /centalis_school_test');
  if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') throw new Error('refusing to run tests: database host must be localhost');
  return url;
}
