import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const BAD_SECRETS = new Set(['dev-only-secret-change-me', 'change-me-to-a-long-random-string']);

function fail(msg: string): never {
  throw new Error(`Config error: ${msg}`);
}

const jwtSecret = process.env.JWT_SECRET || '';
if (!jwtSecret) fail('JWT_SECRET is not set (see .env.example)');
if (jwtSecret.length < 32) fail('JWT_SECRET must be at least 32 characters');
if (BAD_SECRETS.has(jwtSecret) || /change-?me/i.test(jwtSecret)) fail('JWT_SECRET is still the example value; set a long random one');

const databaseUrl = process.env.DATABASE_URL || '';
if (!databaseUrl) fail('DATABASE_URL is not set');

const tz = process.env.SCHOOL_TZ || 'Africa/Blantyre';
if (tz !== 'UTC' && !Intl.supportedValuesOf('timeZone').includes(tz)) fail(`SCHOOL_TZ "${tz}" is not a valid IANA time zone`);

// Only an explicit opt-in turns rate limiting off, and never in production.
const disableRateLimit = process.env.DISABLE_RATE_LIMIT_FOR_TESTS === '1';
if (disableRateLimit && process.env.NODE_ENV === 'production') fail('DISABLE_RATE_LIMIT_FOR_TESTS must not be set in production');
if (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'true') fail('COOKIE_SECURE must be "true" in production');

const trustRaw = process.env.TRUST_PROXY || 'loopback';
const trustProxy: string | number = /^\d+$/.test(trustRaw) ? Number(trustRaw) : trustRaw;

export const config = {
  databaseUrl,
  host: process.env.HOST || '127.0.0.1',
  trustProxy,
  jwtSecret,
  port: Number(process.env.PORT || 4200),
  tz,
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  disableRateLimit,
  // true only for demo deployments; never with real school data
  demoMode: process.env.DEMO_MODE === 'true',
  tokenTtlSec: 12 * 3600,
  tokenRenewBelowSec: 6 * 3600,
  maxFailedLogins: 5,
  lockMinutes: 15,
  maxMoney: 100_000_000,
};
