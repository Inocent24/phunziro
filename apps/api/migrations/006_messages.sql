-- Centalis School, Phase 3 (part 1): messages to parents, credits, templates, instalment plans.
-- Message credits are counted in messages: one SMS segment or one WhatsApp message = 1 credit. Money columns are bigint.

ALTER TABLE guardians
  ADD COLUMN has_whatsapp boolean NOT NULL DEFAULT false,
  ADD COLUMN messages_opt_out boolean NOT NULL DEFAULT false;

-- One row per school. A school without a row uses these same defaults (receipts on, absence alerts off, Centalis pays).
CREATE TABLE message_settings (
  school_id uuid PRIMARY KEY REFERENCES schools(id),
  billing_mode text NOT NULL DEFAULT 'included' CHECK (billing_mode IN ('included','credits')),
  send_receipts boolean NOT NULL DEFAULT true,
  send_absence_alerts boolean NOT NULL DEFAULT false,
  quiet_start smallint NOT NULL DEFAULT 20 CHECK (quiet_start BETWEEN 0 AND 23),
  quiet_end smallint NOT NULL DEFAULT 6 CHECK (quiet_end BETWEEN 0 AND 23),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE message_templates (
  school_id uuid NOT NULL REFERENCES schools(id),
  name text NOT NULL CHECK (name IN ('fee_reminder','payment_receipt','absence_alert','results_ready','general_notice')),
  body text NOT NULL CHECK (length(body) BETWEEN 5 AND 600),
  whatsapp_template text CHECK (whatsapp_template IS NULL OR whatsapp_template ~ '^[a-z0-9_]{1,512}$'),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, name)
);

-- The outbox. guardian_id has no cascade: editing a pupil replaces guardian rows, and the message history must stay.
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  campus_id uuid REFERENCES campuses(id),
  pupil_id uuid REFERENCES pupils(id),
  guardian_id uuid REFERENCES guardians(id) ON DELETE SET NULL,
  payment_id uuid REFERENCES payments(id),
  term_id uuid REFERENCES terms(id),
  batch_id uuid,
  to_phone text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('sms','whatsapp')),
  template text NOT NULL,
  wa_template text,
  wa_params jsonb,
  body text NOT NULL,
  segments int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','skipped')),
  attempts int NOT NULL DEFAULT 0,
  error text,
  provider text,
  provider_id text,
  est_cost_tambala bigint NOT NULL DEFAULT 0,
  cost_tambala bigint,
  credits_charged int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  sent_at timestamptz,
  dedupe_key text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX messages_dedupe ON messages (school_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX messages_queue ON messages (next_attempt_at) WHERE status = 'queued';
CREATE INDEX messages_outbox ON messages (school_id, campus_id, status, created_at DESC);
CREATE INDEX messages_pupil ON messages (pupil_id);

-- Credits: positive = top-up (by Centalis), negative = used by a message, positive again = refunded when a message ended up failed.
CREATE TABLE message_credit_ledger (
  id bigserial PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools(id),
  amount int NOT NULL CHECK (amount <> 0),
  reason text NOT NULL CHECK (reason IN ('top_up','adjustment','send','refund')),
  message_id uuid REFERENCES messages(id),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX credit_ledger_school ON message_credit_ledger (school_id, id DESC);

-- Optional instalment plan for a term. No plan = no instalments, nothing changes. An instalment has a percent or an amount or neither
-- (neither = equal shares), and an optional due date.
CREATE TABLE instalment_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  term_id uuid NOT NULL REFERENCES terms(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (term_id)
);
CREATE TABLE instalments (
  plan_id uuid NOT NULL REFERENCES instalment_plans(id) ON DELETE CASCADE,
  seq int NOT NULL CHECK (seq BETWEEN 1 AND 12),
  percent int CHECK (percent BETWEEN 1 AND 100),
  amount bigint CHECK (amount > 0),
  due_date date,
  PRIMARY KEY (plan_id, seq),
  CHECK (percent IS NULL OR amount IS NULL)
);
