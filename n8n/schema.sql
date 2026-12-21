-- Table used by the "Store autopsy" node of the n8n workflow.
-- The app keeps its own, richer table (see migrations/).
CREATE TABLE IF NOT EXISTS n8n_autopsies (
  external_id  text PRIMARY KEY,
  title        text NOT NULL,
  primary_gap  text NOT NULL,
  confidence   numeric NOT NULL,
  analysis     jsonb NOT NULL,
  report_md    text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
