# Centalis School: project notes

School management system (pupils, fees, attendance, marks, report cards, parent messages) that Centalis sells to Malawian schools. Plan, data model and the systems each feature is modelled on (Zeraki, ShuleSoft, Classter, Arbor): `docs/PLAN.md`. Website copy that sets the scope: `~/Projects/centalis/docs/school-management-copy.md`.

- Stack mirrors `~/WebstormProjects/gym-manager` (React + Vite PWA, Express 5 + TS, PostgreSQL, vitest). Ports: API 4200, web 5200.
- Demo data only until the owner says the app is ready. No real pupil or parent data in the repo or seed. At launch: set DEMO_MODE=false (removes the demo login buttons) and remove the demo accounts.
- Money is whole kwacha in bigint. Payments are voided, never deleted. Pupils are never hard-deleted.
- Not deployed. No tunnels or public previews. Commit locally; never push unless asked. No AI attribution lines in commits.
- Stop dev servers by their saved PIDs only, never `pkill` by name.

## Skills
Shared skills are symlinked into `.claude/skills/` (same set as the other projects, pointing at `~/.agents/skills/`, `~/.claude/skills/` and `~/Projects/.shared-skills/`). Add new shared skills here as symlinks, never home-level only.
