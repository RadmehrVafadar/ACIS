CREATE TABLE IF NOT EXISTS acis_workers (
  id text PRIMARY KEY,
  hostname text NOT NULL,
  volume_id uuid NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS acis_attempts (
  id uuid PRIMARY KEY,
  worker_id text NOT NULL REFERENCES acis_workers(id),
  owner_uid text NOT NULL,
  summary jsonb NOT NULL,
  revision bigint NOT NULL,
  content_hash text NOT NULL,
  -- JSON preserves escaped control characters in learner output and chat.
  record json NOT NULL
);

CREATE INDEX IF NOT EXISTS acis_attempt_history ON acis_attempts
  (owner_uid, ((summary->>'createdAt')::bigint) DESC);
CREATE INDEX IF NOT EXISTS acis_attempt_worker ON acis_attempts (worker_id);
CREATE INDEX IF NOT EXISTS acis_unfinished_attempt ON acis_attempts (owner_uid)
  WHERE summary->>'status' NOT IN ('review', 'stopped');

-- One reservation per account, even when importing several pre-limit attempts.
CREATE TABLE IF NOT EXISTS acis_open_owners (owner_uid text PRIMARY KEY);
