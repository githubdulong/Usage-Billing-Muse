import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const snapshots = sqliteTable("snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  syncedAt: integer("synced_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  hasSubscription: integer("has_subscription").notNull().default(0),
  weeklyUsedPct: real("weekly_used_pct").notNull(),
  resetAt: text("reset_at").notNull(),
  extraRemainingTokens: integer("extra_remaining_tokens").notNull(),
  extraUsedPct: real("extra_used_pct").notNull(),
  cloudTotalGb: real("cloud_total_gb").notNull(),
  cloudUsedGb: real("cloud_used_gb").notNull(),
  cloudBreakdown: text("cloud_breakdown").notNull().default("[]"),
  imageFiles: integer("image_files").notNull().default(0),
  videoFiles: integer("video_files").notNull().default(0),
  mediaMb: real("media_mb").notNull().default(0),
  plans: text("plans").notNull().default("[]"),
});

// One-time sync tokens: refreshUsage (owner only) mints one and hands it
// to the spawned sync task, whose saveSnapshot callback runs with no
// viewer. Only the SHA-256 hash is stored; a token is single-use and
// expires in 10 minutes, so a viewer-less caller without a fresh token
// cannot forge a snapshot.
export const syncTokens = sqliteTable("sync_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
});

// Owner's appearance settings, persisted server-side so they survive
// webview cache clears and device changes. Singleton row id=1.
export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  lang: text("lang", { enum: ["zh", "en"] }).notNull().default("zh"),
  mode: text("mode", { enum: ["auto", "light", "dark"] }).notNull().default("auto"),
  sound: integer("sound").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});
