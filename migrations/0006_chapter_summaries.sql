CREATE TABLE chapter_summaries (
  chapter_id TEXT PRIMARY KEY NOT NULL REFERENCES chapters (id) ON DELETE CASCADE,
  chapter_version INTEGER NOT NULL CHECK (typeof(chapter_version) = 'integer' AND chapter_version BETWEEN 1 AND 9007199254740991),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version BETWEEN 1 AND 9007199254740991),
  text TEXT NOT NULL CHECK (typeof(text) = 'text' AND length(CAST(text AS BLOB)) <= 6000),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer' AND updated_at >= 0)
);
