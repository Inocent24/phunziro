-- Centalis School, Phase 2: attendance, subjects, marks, grading, report cards, promotion.
-- Nothing here is ever hard-deleted by the app; marks and attendance rows are updated in place and audited.

ALTER TABLE schools
  ADD COLUMN term_label text NOT NULL DEFAULT 'Term' CHECK (length(trim(term_label)) BETWEEN 1 AND 20),
  ADD COLUMN class_label text NOT NULL DEFAULT 'Class' CHECK (length(trim(class_label)) BETWEEN 1 AND 20),
  ADD COLUMN hold_reports_until_fees_cleared boolean NOT NULL DEFAULT false;

CREATE TABLE subjects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  name text NOT NULL,
  code text,
  level text NOT NULL DEFAULT 'both' CHECK (level IN ('primary','secondary','both')),
  sort_order int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (school_id, name)
);

CREATE TABLE stream_subjects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  stream_id uuid NOT NULL REFERENCES streams(id),
  subject_id uuid NOT NULL REFERENCES subjects(id),
  teacher_id uuid REFERENCES users(id),
  UNIQUE (stream_id, subject_id)
);
CREATE INDEX stream_subjects_teacher ON stream_subjects (teacher_id);

CREATE TABLE grading_schemes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  name text NOT NULL,
  ranking_method text NOT NULL DEFAULT 'average_percent' CHECK (ranking_method IN ('average_percent','best_six_points')),
  best_n int NOT NULL DEFAULT 6 CHECK (best_n BETWEEN 1 AND 20),
  compulsory_subject_id uuid REFERENCES subjects(id),
  UNIQUE (school_id, name)
);
CREATE TABLE grade_bands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scheme_id uuid NOT NULL REFERENCES grading_schemes(id) ON DELETE CASCADE,
  min_percent numeric(5,2) NOT NULL CHECK (min_percent BETWEEN 0 AND 100),
  grade text NOT NULL,
  points int,
  remark text,
  UNIQUE (scheme_id, min_percent)
);

CREATE TABLE report_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  name text NOT NULL,
  config jsonb NOT NULL,
  UNIQUE (school_id, name)
);

ALTER TABLE classes
  ADD COLUMN grading_scheme_id uuid REFERENCES grading_schemes(id),
  ADD COLUMN report_template_id uuid REFERENCES report_templates(id);

CREATE TABLE assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  stream_subject_id uuid NOT NULL REFERENCES stream_subjects(id),
  term_id uuid NOT NULL REFERENCES terms(id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('test','exam')),
  max_mark numeric(6,2) NOT NULL CHECK (max_mark > 0),
  weight numeric(6,2) NOT NULL CHECK (weight > 0),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (stream_subject_id, term_id, name)
);
CREATE INDEX assessments_term ON assessments (term_id);

-- score NULL = blank (the pupil was absent from the test). Blank marks are ignored in the term result.
CREATE TABLE marks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id uuid NOT NULL REFERENCES assessments(id),
  pupil_id uuid NOT NULL REFERENCES pupils(id),
  score numeric(6,2) CHECK (score >= 0),
  client_uuid uuid NOT NULL UNIQUE,
  client_ts timestamptz NOT NULL,
  entered_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assessment_id, pupil_id)
);
CREATE INDEX marks_pupil ON marks (pupil_id);

CREATE TABLE attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  pupil_id uuid NOT NULL REFERENCES pupils(id),
  stream_id uuid NOT NULL REFERENCES streams(id),
  date date NOT NULL,
  status text NOT NULL CHECK (status IN ('present','absent','late','excused')),
  client_uuid uuid NOT NULL UNIQUE,
  client_ts timestamptz NOT NULL,
  marked_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pupil_id, date)
);
CREATE INDEX attendance_stream_date ON attendance (stream_id, date);

CREATE TABLE report_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  pupil_id uuid NOT NULL REFERENCES pupils(id),
  term_id uuid NOT NULL REFERENCES terms(id),
  class_teacher_comment text,
  head_comment text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pupil_id, term_id)
);

-- Which stream a pupil was in, and when. Kept by a trigger so every way of moving a pupil is recorded.
CREATE TABLE pupil_stream_history (
  id bigserial PRIMARY KEY,
  pupil_id uuid NOT NULL REFERENCES pupils(id),
  stream_id uuid NOT NULL REFERENCES streams(id),
  started_on date NOT NULL,
  ended_on date
);
CREATE INDEX pupil_stream_history_pupil ON pupil_stream_history (pupil_id);
CREATE INDEX pupil_stream_history_stream ON pupil_stream_history (stream_id);
INSERT INTO pupil_stream_history(pupil_id, stream_id, started_on) SELECT id, stream_id, admitted_on FROM pupils;

CREATE FUNCTION track_stream_history() RETURNS trigger AS $$
DECLARE d date := COALESCE(NULLIF(current_setting('app.today', true), ''), to_char(current_date, 'YYYY-MM-DD'))::date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO pupil_stream_history(pupil_id, stream_id, started_on) VALUES (NEW.id, NEW.stream_id, NEW.admitted_on);
  ELSIF NEW.stream_id <> OLD.stream_id THEN
    UPDATE pupil_stream_history SET ended_on = d WHERE pupil_id = NEW.id AND ended_on IS NULL;
    INSERT INTO pupil_stream_history(pupil_id, stream_id, started_on) VALUES (NEW.id, NEW.stream_id, d);
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER pupils_stream_history AFTER INSERT OR UPDATE OF stream_id ON pupils
  FOR EACH ROW EXECUTE FUNCTION track_stream_history();

-- One promotion per campus per academic year (guards against promoting twice).
CREATE TABLE promotion_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id),
  campus_id uuid NOT NULL REFERENCES campuses(id),
  academic_year_id uuid NOT NULL REFERENCES academic_years(id),
  run_by uuid REFERENCES users(id),
  run_at timestamptz NOT NULL DEFAULT now(),
  summary jsonb,
  UNIQUE (campus_id, academic_year_id)
);
