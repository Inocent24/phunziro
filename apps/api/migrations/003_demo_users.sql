-- Marks the seeded demo accounts. Only these can be used by the one-tap demo login (and only when DEMO_MODE=true).
ALTER TABLE users ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
