-- Centalis School, Phase 3 (part 2): expenses, remembered statement-import mapping. Expenses are voided, never deleted.

CREATE TABLE expense_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 60),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX expense_categories_name ON expense_categories (school_id, lower(name));

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  campus_id uuid NOT NULL REFERENCES campuses(id),
  category_id uuid NOT NULL REFERENCES expense_categories(id),
  spent_on date NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  paid_to text NOT NULL CHECK (length(trim(paid_to)) > 0),
  method text NOT NULL CHECK (method IN ('cash','bank','airtel_money','tnm_mpamba')),
  reference text,
  note text,
  recorded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid REFERENCES users(id),
  void_reason text,
  CHECK ((voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX expenses_report ON expenses (school_id, campus_id, spent_on);

-- The column mapping the bursar chose for a mobile-money statement, kept per school so the next import is one click.
CREATE TABLE import_mappings (
  school_id uuid NOT NULL REFERENCES schools(id),
  kind text NOT NULL CHECK (kind IN ('mobile_money')),
  mapping jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, kind)
);
