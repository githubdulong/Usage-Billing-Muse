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
