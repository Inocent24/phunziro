import path from 'path';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import { migrate } from '../src/migrate';
import { assertTestDb } from './guard';

export default async function setup() {
  dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
  const url = assertTestDb(process.env.TEST_DATABASE_URL);
  const pool = new Pool({ connectionString: url });
  await migrate(pool);
  await pool.end();
}
