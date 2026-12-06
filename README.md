# Centalis School

School management PWA (pupils and fees first). See `docs/PLAN.md` for the plan and `CLAUDE.md` for project rules.
Monorepo: `apps/api` (Express 5 + TypeScript + PostgreSQL) and `apps/web` (React + Vite + PWA).

## Setup
```bash
npm install
cp .env.example .env     # set DATABASE_URL users; JWT_SECRET: openssl rand -base64 48
createdb centalis_school && createdb centalis_school_test
npm run migrate
npm run seed             # demo school; logins written to apps/api/SEED_CREDENTIALS.local.md (gitignored)
npm test                 # vitest + supertest on centalis_school_test
npm run dev              # API on 127.0.0.1:4200, web on :5200 (proxies /api)
npm run build
```
`DEMO_MODE=true` in `.env` shows one-tap demo login buttons on the login page (only for accounts flagged `is_demo`); keep it `false` anywhere with real data.
Demo data only. Money is whole kwacha (bigint). Payments are voided, never deleted; pupils are never hard-deleted.

## Phase 2 (attendance, marks, report cards, offline)
`npm run migrate` then `npm run seed`: on an existing database the seed only adds the missing Phase 2 demo data (subjects, teachers, marks, attendance) and appends the new demo logins to `apps/api/SEED_CREDENTIALS.local.md`; existing logins are untouched.
Classes are school-defined (name, sort order, level): promotion moves a class to the next sort order within its level. Grading schemes and report templates ship as editable starting values; the owner assigns them per class in Settings.
Attendance and mark entry keep working offline: saves go to an IndexedDB outbox and sync by `client_uuid` (idempotent, last write wins).
