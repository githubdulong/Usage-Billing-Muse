DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  synced_at INTEGER NOT NULL,
  has_subscription INTEGER NOT NULL DEFAULT 0,
  weekly_used_pct REAL NOT NULL,
  reset_at TEXT NOT NULL,
  extra_remaining_tokens INTEGER NOT NULL,
  extra_used_pct REAL NOT NULL,
  cloud_total_gb REAL NOT NULL,
  cloud_used_gb REAL NOT NULL,
  cloud_breakdown TEXT NOT NULL DEFAULT '[]',
  image_files INTEGER NOT NULL DEFAULT 0,
  video_files INTEGER NOT NULL DEFAULT 0,
  media_mb REAL NOT NULL DEFAULT 0,
  plans TEXT NOT NULL DEFAULT '[]'
);
