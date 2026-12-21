CREATE TABLE IF NOT EXISTS autopsies (
  id            uuid PRIMARY KEY,
  source        text NOT NULL,
  external_id   text NOT NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts      integer NOT NULL DEFAULT 0,
  title         text NOT NULL,
  bug_url       text,
  request       jsonb NOT NULL,
  evidence      jsonb,
  analysis      jsonb,
  analyzer      text,
  report_md     text,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  next_run_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id)
);

-- The worker's claim query scans only due, queued rows.
CREATE INDEX IF NOT EXISTS autopsies_queue_idx ON autopsies (next_run_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS autopsies_created_idx ON autopsies (created_at DESC);
CREATE INDEX IF NOT EXISTS autopsies_gap_idx ON autopsies ((analysis ->> 'primaryGap')) WHERE status = 'done';
