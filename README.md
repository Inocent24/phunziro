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
