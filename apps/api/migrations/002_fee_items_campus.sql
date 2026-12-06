-- A fee item can belong to one campus only (e.g. boarding at one campus). NULL = charged at every campus.
ALTER TABLE fee_items ADD COLUMN campus_id uuid REFERENCES campuses(id);
ALTER TABLE fee_items DROP CONSTRAINT fee_items_term_id_class_id_name_key;
CREATE UNIQUE INDEX fee_items_unique_name ON fee_items (term_id, class_id, name, COALESCE(campus_id, '00000000-0000-0000-0000-000000000000'::uuid));
