CREATE TABLE workspaces (
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  template text NOT NULL CHECK (template IN ('typescript', 'javascript', 'python')),
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_workspace ON projects(workspace_id);

CREATE TABLE files (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path text NOT NULL,
  content text NOT NULL,
  PRIMARY KEY (project_id, path)
);

CREATE TABLE tasks (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  instruction text NOT NULL,
  recipe text,
  state text NOT NULL DEFAULT 'QUEUED' CHECK (state IN (
    'QUEUED', 'RUNNING', 'PROPOSAL_READY', 'AWAITING_APPROVAL',
    'TESTING', 'COMPLETED', 'FAILED', 'CANCELLED', 'REJECTED'
  )),
  summary text,
  proposal jsonb,
  base_revision integer,
  approved_snapshot jsonb,
  result jsonb,
  iteration integer NOT NULL DEFAULT 0,
  retries integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (project_id, request_id)
);

CREATE TABLE jobs (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('propose', 'test')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'done', 'dead', 'cancelled')),
  attempt integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  worker_id uuid,
  claim_token uuid,
  lease_until timestamptz,
  deadline timestamptz,
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX jobs_pending ON jobs(available_at) WHERE status = 'pending';
CREATE INDEX jobs_leased ON jobs(lease_until) WHERE status = 'running';
CREATE INDEX jobs_task ON jobs(task_id);

CREATE TABLE task_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind text NOT NULL,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_task_cursor ON task_events(task_id, id);

CREATE TABLE workers (
  id uuid PRIMARY KEY,
  last_seen timestamptz NOT NULL DEFAULT now()
);
