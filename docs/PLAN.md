# Phunziro: build plan (started 2026-12-06; working name was "Centalis School")

A school management system that Centalis sells to Malawian schools. The scope comes from the
website copy in `~/Projects/centalis/docs/school-management-copy.md`. Every feature promised there
must exist before that page goes live; anything not built gets cut from the page.

## Modelled on systems that already work (research 2026-12-06)
| Pattern we copy | From | Where it lands |
|---|---|---|
| Bill every pupil in one action at the start of term; unpaid balance carries forward as arrears | ShuleSoft, Zeraki Finance | Phase 1 fees |
| One payment reference per pupil (ShuleSoft "control number"); we use the admission number so parents quote it on Airtel Money / TNM Mpamba | ShuleSoft | Phase 1 fees |
| Optional fee items assigned to some pupils only (transport, boarding, lunch) | ShuleSoft | Phase 1 fees |
| Fee balances, receipts and reminders sent to parents by SMS/WhatsApp; bulk messages | Zeraki, ShuleSoft | Phase 3 |
| Finance usable on a phone; expenses and a cash-flow summary | Zeraki Finance | Phase 1 phone layout; expenses Phase 3 |
| Modules switched on per school, so a school can start with fees only | Classter (12 modules, pay for what you use) | Phase 1 settings |
| One record per pupil from admission to leaving; year-end promotion to the next class | Classter | Phase 1 pupils; promotion Phase 2 |
| Marking rules and report card templates set by the school | Classter gradebook | Phase 2 |
| Mark sheet in once; report forms and analysis (class mean, subject means, positions, change since last exam) come out | Zeraki Analytics | Phase 2 |
| Digital registers; same-day absence alert to parents; attendance pattern report | Arbor | Phase 2 + 3 |
| Dashboards with alerts on changes in attendance or results | Arbor | Phase 3 |
| Optional "hold report card until fees are cleared" setting | SukuluHub (a Malawi competitor) | Phase 2, off by default |
| Statement import to match mobile-money payments | Kenyan practice (paybill CSV import) | Phase 3 |

Not copied: parent apps and parent logins (Arbor). The copy promises parents need no app.

Sources: zeraki.app/zeraki-finance, zeraki.app/zeraki-analytics, classter.com/product/modules, arbor-education.com/school-mis, shulesoft.co/account, shulesoft.co/learnmore. These are vendor claims; we copy the workflows, not their wording or design.

## Stack (same as The Blueprint Gym, already proven on free hosting)
- `apps/web`: React 18 + Vite + TypeScript, PWA (vite-plugin-pwa). Phone-first for teachers, works on a laptop for the bursar and head.
- `apps/api`: Express 5 + TypeScript, `pg`, zod, JWT in an httpOnly cookie, bcryptjs, helmet, rate limit.
- PostgreSQL 16 (local: `centalis_school`, tests: `centalis_school_test`). Plain SQL migrations.
- Tests: vitest + supertest against the test database.
- Ports: API 4200, web 5200.

## Core design decisions
- **Multi-school ready from day one.** Every business table has `school_id`. One deployment can serve many schools later; v1 runs with one.
- **Multi-campus.** `campuses` belong to a school. Pupils, streams and staff belong to a campus. The owner sees all campuses; everyone else sees their campus.
- **Money is whole kwacha** in `bigint` columns (no tambala, no floats).
- **Never hard-delete pupils, payments or marks.** Pupils get a status (active, left, transferred, graduated). Payments are voided with a reason, not deleted. Every change to money and marks goes in an audit log.
- **Parents have no login in v1.** They get SMS/WhatsApp (copy promises "no app needed").
- **Client-generated UUIDs** on attendance and marks rows so offline entries sync without duplicates.
- **Malawi phone numbers** validated like the gym app (`phone.ts`): 09xxxxxxxx / 08xxxxxxxx, stored as +265.
- **Time zone** Africa/Blantyre.

## Roles
| Role | Sees | Can do |
|---|---|---|
| owner | all campuses | everything, staff accounts, school settings |
| head | own campus | everything on the campus except staff accounts and school settings |
| bursar | own campus | fee structure, bills, payments, receipts, fee reports; reads pupils |
| teacher | own streams/subjects | attendance for their streams, marks for their subjects; reads class lists |

## Data model (main tables)
- `schools` (name, motto, logo path, level: primary/secondary/both, receipt prefix)
- `campuses` (school_id, name, location)
- `users` (school_id, campus_id nullable for owner, name, phone, password_hash, role, active)
- `academic_years`, `terms` (year, term 1/2/3, start/end dates, one current term per school)
- `classes` (school_id, name e.g. "Standard 5", "Form 3", sort order, level)
- `streams` (campus_id, class_id, name e.g. "A", class_teacher_id)
- `pupils` (school_id, campus_id, admission_no unique per school, first/last name, sex, date of birth, stream_id, status, admitted_on, left_on, notes)
- `guardians` (name, phone, relationship) + `pupil_guardians` (primary contact flag)
- `school_modules` (school_id, module: fees/attendance/marks/messages, enabled)
- `fee_items` (term_id, class_id, name e.g. Tuition / Boarding / Development, amount, optional flag) + `pupil_fee_items` (which pupils take an optional item such as transport)
- `pupil_discounts` (pupil_id, term_id, kind: bursary/sibling/staff/other, fixed amount or percent, note)
- `bills` (pupil_id, term_id, total, generated from fee items minus discounts; regenerable until a payment exists, then adjust by adding lines)
- `bill_lines` (bill_id, description, amount; negative for discounts)
- `payments` (pupil_id, term_id, amount, method: cash/bank/airtel_money/tnm_mpamba, reference, paid_on, receipt_no sequential per school, recorded_by, voided_at, void_reason)
- `subjects`, `stream_subjects` (stream, subject, teacher_id)
- `assessments` (term_id, stream_subject, name, kind: test/exam, max_mark, weight)
- `marks` (assessment_id, pupil_id, score, client_uuid, entered_by)
- `grading_schemes` + `grade_bands` (min %, grade, points, remark); defaults seeded for primary, JCE and MSCE
- `attendance` (pupil_id, stream_id, date, status: present/absent/late, client_uuid, marked_by)
- `report_comments` (pupil_id, term_id, class teacher comment, head comment)
- `messages` (outbox: to phone, channel sms/whatsapp, body, status, provider id, related pupil)
- `audit_log` (who, what, entity, before/after JSON, at)

## Phases
### Phase 1: foundation + fees (first build)
1. Monorepo scaffold copied in shape from gym-manager (workspaces, scripts, tsconfig, vitest, PWA shell).
2. Auth (phone + password), roles, campus scoping middleware, staff accounts (owner only).
3. School settings, campuses, academic years and terms, classes and streams.
4. Pupils and guardians: add, edit, search, filter by class/stream/status, move stream, mark as left.
5. Fees: fee structure per class per term (compulsory + optional items), discounts/bursaries, bill the whole school for a term in one action with arrears from earlier terms carried forward as a bill line, admission number shown as the payment reference, record payments (all four methods), printable receipt page, void payment with reason, pupil statement (bills vs payments), defaulters list by class, daily and termly collection report.
6. Seed: one demo school with 2 campuses, classes, streams, ~60 demo pupils, guardians, fee structure, some payments. Demo logins for each role. Demo data only.
7. Tests for auth, scoping (a bursar on campus A must not see campus B), fee maths, receipt numbering, voiding.

### Phase 2: attendance, marks, report cards, offline
- Daily attendance per stream on the phone; absences list.
- Subjects, teacher assignment, assessments, mark entry grid, totals, class positions.
- Grading schemes (primary, JCE, MSCE points); report card with school name/logo, comments; PDF download and print.
- Offline: IndexedDB queue for attendance and marks, background sync, "saved on phone, waiting to sync" state.
- Leaving: transfer letter + full history printout.

### Phase 3: parents, head's dashboard, export
- Messages outbox with a provider interface: `log` driver in dev; SMS provider (e.g. Africa's Talking) and WhatsApp added when the owner chooses one and pays for it. WhatsApp click-to-chat links as the free fallback.
- Notices: balance reminders, receipts, absence alerts, results.
- Head/owner dashboard: enrolment, attendance today, fees collected vs owed, results by class; owner sees all campuses.
- Export: CSV per area + a full-school zip.

## Decisions from the user (2026-12-06)
- **Class structures vary by school; adjust per school.** Many private secondary schools run Form 1–6 and many private primary schools Standard 1–6. Classes are fully school-defined (name, sort order, level); promotion uses sort order, and the last class of a level graduates. Grading schemes (incl. an IGCSE/A-level style letter scheme) are assigned per class, never tied to a class name.
- **Schools first.** Universities need programmes, semesters with credit hours, course registration, GPA/transcripts, student logins, sponsors (loans board) and admissions, so a university edition would be a separate product built on the same fees/payments core, later. Small private colleges may fit the schools version with light changes (semesters instead of terms, programme + year instead of class), so avoid hard-coding "Term" and "Form" in a way that blocks this.
- Product name: **Phunziro** ("lesson", Chichewa), sold as "Phunziro by Centalis" (user 2026-12-06; replaced the working name Centalis School; "Nzeru" dropped because Nzeru Hub (UNDP/ICTAM) and the Nzeru WhatsApp robot already exist in Malawian education). Rename the app after Phase 3, with the restyle.
- Messages: **both SMS and WhatsApp**. Who pays varies by deal, so it is a per-school setting: messages included in the school's package (Centalis pays) or the school pays (message credits topped up). Build a provider interface plus a per-school message ledger (sent, cost, credits). The provider is still to be chosen: compare SMS gateways that reach Airtel and TNM numbers in Malawi, and the WhatsApp Business Cloud API, before Phase 3.
  - Provider research (2026-12-06, published rates; confirm with quotes before signing):
    - SMS via Africa's Talking: Airtel MWK 15–21, TNM MWK 20–26 per SMS, cheaper with volume (africastalking.com/pricing). Resellers are dearer, e.g. Yoola MWK 30–40.
    - WhatsApp Cloud API direct from Meta (no reseller markup): a utility template is about US$0.004 per message, roughly MWK 7. Meta must approve the templates first. From 2026-10-01, utility templates sent inside the 24-hour window are charged too.
    - Plan: send by WhatsApp when the guardian has it, otherwise fall back to SMS, so the cheaper channel is used and every parent is still reached. Each guardian record gets a "has WhatsApp" flag.
- Report cards: **layout depends on the school**. Report cards are configurable per school: which columns (marks, grade, points, position, comments), the grading scheme, the header (name, logo, motto, address), the comment fields and the signatures. Ship 2–3 good starting templates (primary, JCE/junior secondary, MSCE/senior secondary) that a school can adjust.
- Instalments: **no fixed dates by default; flexible per school.** Pupils can pay any amount at any time (Phase 1). Add an optional per-school instalment plan later: the school decides how many instalments and, if it wants, a due date for each. Reminders and the defaulters list use the plan only when the school has set one.
