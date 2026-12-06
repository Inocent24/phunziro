-- Centalis School, Phase 1. Money is whole kwacha in bigint. Nothing about pupils or payments is ever hard-deleted.

CREATE TABLE schools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  motto text,
  logo_path text,
  level text NOT NULL DEFAULT 'secondary' CHECK (level IN ('primary','secondary','both')),
  receipt_prefix text NOT NULL DEFAULT 'R' CHECK (receipt_prefix ~ '^[A-Z0-9]{1,8}$'),
  receipt_counter bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE school_modules (
  school_id uuid NOT NULL REFERENCES schools(id),
  module text NOT NULL CHECK (module IN ('fees','attendance','marks','messages')),
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (school_id, module)
);

CREATE TABLE campuses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  name text NOT NULL,
  location text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, name)
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  campus_id uuid REFERENCES campuses(id),
  full_name text NOT NULL,
  phone text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','head','bursar','teacher')),
  is_active boolean NOT NULL DEFAULT true,
  token_version int NOT NULL DEFAULT 0,
  failed_login_count int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((role = 'owner') OR campus_id IS NOT NULL)
);

CREATE TABLE academic_years (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  name text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  UNIQUE (school_id, name),
  CHECK (end_date >= start_date)
);

CREATE TABLE terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  academic_year_id uuid NOT NULL REFERENCES academic_years(id),
  number int NOT NULL CHECK (number BETWEEN 1 AND 3),
  start_date date NOT NULL,
  end_date date NOT NULL,
  is_current boolean NOT NULL DEFAULT false,
  UNIQUE (academic_year_id, number),
  CHECK (end_date >= start_date)
);
-- exactly one current term per school (at most one; the API keeps one set)
CREATE UNIQUE INDEX terms_one_current ON terms (school_id) WHERE is_current;

CREATE TABLE classes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  name text NOT NULL,
  level text NOT NULL DEFAULT 'secondary' CHECK (level IN ('primary','secondary')),
  sort_order int NOT NULL DEFAULT 0,
  UNIQUE (school_id, name)
);

CREATE TABLE streams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  campus_id uuid NOT NULL REFERENCES campuses(id),
  class_id uuid NOT NULL REFERENCES classes(id),
  name text NOT NULL,
  class_teacher_id uuid REFERENCES users(id),
  UNIQUE (campus_id, class_id, name)
);

CREATE TABLE pupils (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  campus_id uuid NOT NULL REFERENCES campuses(id),
  admission_no text NOT NULL,
  first_name text NOT NULL,
  last_name text NOT NULL,
  sex text NOT NULL CHECK (sex IN ('male','female')),
  date_of_birth date,
  stream_id uuid NOT NULL REFERENCES streams(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','left','transferred','graduated')),
  admitted_on date NOT NULL,
  left_on date,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, admission_no)
);
CREATE INDEX pupils_campus ON pupils (school_id, campus_id, status);
CREATE INDEX pupils_stream ON pupils (stream_id);

CREATE TABLE guardians (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  name text NOT NULL,
  phone text NOT NULL,
  relationship text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pupil_guardians (
  pupil_id uuid NOT NULL REFERENCES pupils(id),
  guardian_id uuid NOT NULL REFERENCES guardians(id),
  is_primary boolean NOT NULL DEFAULT false,
  PRIMARY KEY (pupil_id, guardian_id)
);

CREATE TABLE fee_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  term_id uuid NOT NULL REFERENCES terms(id),
  class_id uuid NOT NULL REFERENCES classes(id),
  name text NOT NULL,
  amount bigint NOT NULL CHECK (amount >= 0),
  optional boolean NOT NULL DEFAULT false,
  UNIQUE (term_id, class_id, name)
);
CREATE TABLE pupil_fee_items (
  pupil_id uuid NOT NULL REFERENCES pupils(id),
  fee_item_id uuid NOT NULL REFERENCES fee_items(id) ON DELETE CASCADE,
  PRIMARY KEY (pupil_id, fee_item_id)
);

CREATE TABLE pupil_discounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  pupil_id uuid NOT NULL REFERENCES pupils(id),
  term_id uuid NOT NULL REFERENCES terms(id),
  kind text NOT NULL CHECK (kind IN ('bursary','sibling','staff','other')),
  fixed_amount bigint CHECK (fixed_amount > 0),
  percent int CHECK (percent BETWEEN 1 AND 100),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((fixed_amount IS NULL) <> (percent IS NULL))
);

CREATE TABLE bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  pupil_id uuid NOT NULL REFERENCES pupils(id),
  term_id uuid NOT NULL REFERENCES terms(id),
  total bigint NOT NULL,
  generated_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pupil_id, term_id)
);
CREATE TABLE bill_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id uuid NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('item','optional','discount','arrears')),
  description text NOT NULL,
  amount bigint NOT NULL,
  sort int NOT NULL DEFAULT 0
);
CREATE INDEX bill_lines_bill ON bill_lines (bill_id);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  campus_id uuid NOT NULL REFERENCES campuses(id),
  pupil_id uuid NOT NULL REFERENCES pupils(id),
  term_id uuid NOT NULL REFERENCES terms(id),
  amount bigint NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('cash','bank','airtel_money','tnm_mpamba')),
  reference text,
  paid_on date NOT NULL,
  receipt_no text NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id),
  client_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid REFERENCES users(id),
  void_reason text,
  UNIQUE (school_id, receipt_no),
  CHECK (method = 'cash' OR (reference IS NOT NULL AND length(trim(reference)) > 0)),
  CHECK ((voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX payments_pupil ON payments (pupil_id);
CREATE INDEX payments_report ON payments (school_id, campus_id, paid_on);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  school_id uuid NOT NULL,
  user_id uuid,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  before jsonb,
  after jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_entity ON audit_log (school_id, entity, entity_id);

-- Charges (every bill line except the arrears line, which only restates earlier terms) minus valid payments.
-- balance = charges - paid; positive = the family owes, negative = credit.
CREATE VIEW pupil_balances AS
SELECT p.id AS pupil_id, p.school_id,
  COALESCE((SELECT SUM(bl.amount) FROM bills b JOIN bill_lines bl ON bl.bill_id = b.id
            WHERE b.pupil_id = p.id AND bl.kind <> 'arrears'), 0)::bigint AS charges,
  COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.pupil_id = p.id AND pay.voided_at IS NULL), 0)::bigint AS paid
FROM pupils p;
