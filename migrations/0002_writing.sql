CREATE TABLE stories (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  slot INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 5),
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, slot)
);

CREATE TABLE volumes (
  id TEXT PRIMARY KEY NOT NULL,
  story_id TEXT NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1),
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (story_id, position)
);

CREATE TABLE chapters (
  id TEXT PRIMARY KEY NOT NULL,
  volume_id TEXT NOT NULL REFERENCES volumes (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1),
  title TEXT NOT NULL,
  content_json TEXT NOT NULL CHECK (
    json_valid(content_json) AND length(CAST(content_json AS BLOB)) <= 500000
  ),
  schema_version INTEGER NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (volume_id, position)
);

CREATE TABLE ai_usage_daily (
  day_utc TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  request_count INTEGER NOT NULL CHECK (
    (subject_key = 'global' AND request_count BETWEEN 0 AND 100)
    OR (subject_key GLOB 'u:?*' AND request_count BETWEEN 0 AND 10)
  ),
  PRIMARY KEY (day_utc, subject_key)
) WITHOUT ROWID;
