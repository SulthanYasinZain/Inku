CREATE UNIQUE INDEX volumes_story_id ON volumes (story_id, id);
CREATE UNIQUE INDEX chapters_volume_id ON chapters (volume_id, id);

CREATE TABLE deck_mentions (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND length(replace(id, '-', '')) = 32 AND replace(id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
  ),
  story_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  volume_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  chapter_version INTEGER NOT NULL CHECK (typeof(chapter_version) = 'integer' AND chapter_version BETWEEN 1 AND 9007199254740991),
  start_block INTEGER NOT NULL CHECK (typeof(start_block) = 'integer' AND start_block BETWEEN 0 AND 9007199254740991),
  start_offset INTEGER NOT NULL CHECK (typeof(start_offset) = 'integer' AND start_offset BETWEEN 0 AND 9007199254740991),
  end_block INTEGER NOT NULL CHECK (typeof(end_block) = 'integer' AND end_block BETWEEN 0 AND 9007199254740991),
  end_offset INTEGER NOT NULL CHECK (typeof(end_offset) = 'integer' AND end_offset BETWEEN 0 AND 9007199254740991),
  quote TEXT NOT NULL CHECK (typeof(quote) = 'text' AND length(CAST(quote AS BLOB)) BETWEEN 1 AND 3000),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer' AND created_at >= 0),
  FOREIGN KEY (story_id, entry_id) REFERENCES deck_entries (story_id, id) ON DELETE CASCADE,
  FOREIGN KEY (story_id, volume_id) REFERENCES volumes (story_id, id) ON DELETE CASCADE,
  FOREIGN KEY (volume_id, chapter_id) REFERENCES chapters (volume_id, id) ON DELETE CASCADE,
  CHECK (start_block < end_block OR (start_block = end_block AND start_offset < end_offset)),
  UNIQUE (story_id, entry_id, volume_id, chapter_id, chapter_version, start_block, start_offset, end_block, end_offset)
);

CREATE INDEX deck_mentions_story_entry_id ON deck_mentions (story_id, entry_id, id);
CREATE INDEX deck_mentions_story_volume ON deck_mentions (story_id, volume_id);
CREATE INDEX deck_mentions_volume_chapter ON deck_mentions (volume_id, chapter_id);
