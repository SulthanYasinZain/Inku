CREATE TABLE volume_summaries (
  volume_id TEXT PRIMARY KEY NOT NULL REFERENCES volumes (id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version BETWEEN 1 AND 9007199254740991),
  text TEXT NOT NULL CHECK (typeof(text) = 'text' AND length(CAST(text AS BLOB)) <= 6000),
  source TEXT NOT NULL CHECK (typeof(source) = 'text' AND length(source) BETWEEN 1 AND 256),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer' AND updated_at >= 0)
);
