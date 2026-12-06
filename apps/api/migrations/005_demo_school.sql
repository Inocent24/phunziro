-- Demo logins are limited to schools flagged is_demo (and users flagged is_demo). Existing dev databases: the seeded demo school is flagged here.
ALTER TABLE schools ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
UPDATE schools SET is_demo = true WHERE name = 'Demo Academy';
