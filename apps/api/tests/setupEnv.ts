import path from 'path';
import dotenv from 'dotenv';
import { assertTestDb } from './guard';
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = assertTestDb(process.env.TEST_DATABASE_URL);
process.env.DISABLE_RATE_LIMIT_FOR_TESTS = '1';
