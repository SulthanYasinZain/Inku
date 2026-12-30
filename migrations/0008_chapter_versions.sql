CREATE TABLE chapter_versions (
  chapter_id TEXT NOT NULL REFERENCES chapters (id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version BETWEEN 1 AND 9007199254740991),
  title TEXT NOT NULL,
  content_json TEXT NOT NULL CHECK (
    json_valid(content_json) AND length(CAST(content_json AS BLOB)) <= 500000
  ),
  schema_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chapter_id, version)
) WITHOUT ROWID;
