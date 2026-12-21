PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS special_content (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'video',
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  media_url TEXT DEFAULT '',
  cover_url TEXT DEFAULT '',
  external_url TEXT DEFAULT '',
  body TEXT DEFAULT '',
  published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_special_published_created ON special_content(published, created_at DESC);

CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'سایر',
  name TEXT DEFAULT '',
  contact TEXT DEFAULT '',
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL,
  fingerprint TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_feedback_status_created ON feedback(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_fingerprint_created ON feedback(fingerprint, created_at DESC);

CREATE TABLE IF NOT EXISTS tools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT DEFAULT '',
  description TEXT DEFAULT '',
  free_plan TEXT DEFAULT '',
  url TEXT NOT NULL,
  rank INTEGER,
  published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tools_published_rank ON tools(published, rank);

CREATE TABLE IF NOT EXISTS telegram_queue (
  id TEXT PRIMARY KEY,
  item_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  caption TEXT DEFAULT '',
  thumb TEXT DEFAULT '',
  site_url TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tg_status_created ON telegram_queue(status, created_at DESC);
