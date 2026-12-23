CREATE TABLE deck_entries (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND length(replace(id, '-', '')) = 32 AND replace(id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
  ),
  story_id TEXT NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('character', 'item', 'location')),
  name TEXT NOT NULL CHECK (length(CAST(trim(name) AS BLOB)) > 0),
  summary TEXT NOT NULL,
  details_json TEXT NOT NULL CHECK (
    json_valid(details_json) AND json_type(details_json) = 'object'
    AND length(CAST(details_json AS BLOB)) <= 65536
  ),
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version BETWEEN 1 AND 9007199254740991),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer' AND created_at >= 0),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer' AND updated_at >= 0),
  UNIQUE (story_id, id)
);

CREATE INDEX deck_entries_story_kind_id ON deck_entries (story_id, kind, id);

CREATE TABLE deck_links (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND length(replace(id, '-', '')) = 32 AND replace(id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
  ),
  story_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  label TEXT NOT NULL CHECK (length(CAST(trim(label) AS BLOB)) > 0),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer' AND created_at >= 0),
  FOREIGN KEY (story_id, source_id) REFERENCES deck_entries (story_id, id) ON DELETE CASCADE,
  FOREIGN KEY (story_id, target_id) REFERENCES deck_entries (story_id, id) ON DELETE CASCADE,
  CHECK (source_id <> target_id),
  UNIQUE (story_id, source_id, target_id, label)
);

CREATE INDEX deck_links_story_source_id ON deck_links (story_id, source_id, id);
CREATE INDEX deck_links_story_target_id ON deck_links (story_id, target_id, id);
