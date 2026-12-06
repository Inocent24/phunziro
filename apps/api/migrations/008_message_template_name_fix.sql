-- 006 allowed up to 512 characters in a regular expression, which PostgreSQL rejects when the check runs (the limit is 255).
ALTER TABLE message_templates DROP CONSTRAINT message_templates_whatsapp_template_check;
ALTER TABLE message_templates ADD CONSTRAINT message_templates_whatsapp_template_check CHECK (whatsapp_template IS NULL OR whatsapp_template ~ '^[a-z0-9_]{1,255}$');
