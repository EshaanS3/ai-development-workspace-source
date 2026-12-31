ALTER TABLE workers ADD COLUMN app_mode text NOT NULL DEFAULT 'demo'
  CHECK (app_mode IN ('demo', 'local'));
