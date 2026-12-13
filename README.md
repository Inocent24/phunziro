# Phunziro

School management software for Malawian primary and secondary schools, by Centalis. It works on a phone and on a laptop, and parents need no app.

## What it does

- **Pupils:** one record from admission to leaving, with promotion to the next class at year end
- **Fees:** bill the whole school in one step at the start of term, record payments, print receipts and track balances. Unpaid balances carry over to the next term.
- **Attendance:** teachers mark registers on their phone, even with no internet. Entries sync when the connection comes back.
- **Marks and report cards:** enter marks once and get report cards, class positions and subject averages. Each school sets its own grading.
- **Messages:** send fee reminders and notices to parents by SMS or WhatsApp
- **Expenses:** record school spending next to fees collected
- **Several campuses:** the owner sees every campus; staff see only their own

## Who uses it

| Role | Can do |
|---|---|
| Owner | Everything, including staff accounts and school settings |
| Head teacher | Runs their campus |
| Bursar | Fees, payments, receipts and fee reports |
| Teacher | Attendance and marks for their own classes |

## How it is built

| Part | Folder | Tools |
|---|---|---|
| App | `apps/web` | React, Vite, TypeScript, installable on a phone |
| Server | `apps/api` | Express, TypeScript, PostgreSQL |

## Run it on your computer

You need Node 20 or newer and PostgreSQL 16.

```bash
npm install
cp .env.example .env     # fill in DATABASE_URL; JWT_SECRET: openssl rand -base64 48
createdb phunziro && createdb phunziro_test
npm run migrate
npm run seed             # two demo schools; logins go to apps/api/SEED_CREDENTIALS.local.md
npm run dev              # server on 127.0.0.1:4200, app on http://localhost:5200
```

Tests: `npm test`. Build: `npm run build`.

Set `DEMO_MODE=true` in `.env` to show one-tap demo logins. Keep it `false` anywhere with real school data.

All data in this project is demo data.
