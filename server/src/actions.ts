import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

const breakdownItem = z.object({ label: z.string(), mb: z.number().nonnegative() });
const planItem = z.object({ name: z.string(), price: z.string() });

const snapshotShape = z.object({
  syncedAt: z.string(),
  hasSubscription: z.boolean(),
  weeklyUsedPct: z.number(),
  resetAt: z.string(),
  extraRemainingTokens: z.number(),
  extraUsedPct: z.number(),
  cloudTotalGb: z.number(),
  cloudUsedGb: z.number(),
  cloudBreakdown: z.array(breakdownItem),
  imageFiles: z.number(),
  videoFiles: z.number(),
  mediaMb: z.number(),
  plans: z.array(planItem),
});

// One row of real snapshot history, oldest first. The client derives
// deltas and trend bars from these measured points only.
const historyItem = z.object({
  syncedAt: z.string(),
  weeklyUsedPct: z.number(),
  extraRemainingTokens: z.number(),
  extraUsedPct: z.number(),
  cloudTotalGb: z.number(),
  cloudUsedGb: z.number(),
  imageFiles: z.number(),
  videoFiles: z.number(),
  mediaMb: z.number(),
});

const saveRequest = z.object({
  hasSubscription: z.boolean(),
  weeklyUsedPct: z.number().min(0).max(100),
  resetAt: z.string().min(1),
  extraRemainingTokens: z.number().int().nonnegative(),
  extraUsedPct: z.number().min(0).max(100),
  cloudTotalGb: z.number().positive(),
  cloudUsedGb: z.number().nonnegative(),
  cloudBreakdown: z.array(breakdownItem).max(12),
  imageFiles: z.number().int().nonnegative(),
  videoFiles: z.number().int().nonnegative(),
  mediaMb: z.number().nonnegative(),
  plans: z.array(planItem).max(6),
});

function parseJson<T>(raw: string, fallback: T): T {
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export const Actions = {
  getUsage: defineAction({
    description: "Returns the latest synced usage snapshot plus recent snapshot history (weekly quota, extra credit, cloud storage, generated media counts).",
    request: z.object({}),
    response: z.object({
      snapshot: snapshotShape.nullable(),
      snapshotCount: z.number(),
      history: z.array(historyItem),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.snapshots).orderBy(desc(schema.snapshots.id)).limit(72);
      const all = await db.select({ id: schema.snapshots.id }).from(schema.snapshots);
      const row = rows[0];
      if (!row) return { snapshot: null, snapshotCount: 0, history: [] };
      const history = [...rows].reverse().map((r) => ({
        syncedAt: r.syncedAt.toISOString(),
        weeklyUsedPct: r.weeklyUsedPct,
        extraRemainingTokens: r.extraRemainingTokens,
        extraUsedPct: r.extraUsedPct,
        cloudTotalGb: r.cloudTotalGb,
        cloudUsedGb: r.cloudUsedGb,
        imageFiles: r.imageFiles,
        videoFiles: r.videoFiles,
        mediaMb: r.mediaMb,
      }));
      return {
        snapshotCount: all.length,
        history,
        snapshot: {
          syncedAt: row.syncedAt.toISOString(),
          hasSubscription: row.hasSubscription === 1,
          weeklyUsedPct: row.weeklyUsedPct,
          resetAt: row.resetAt,
          extraRemainingTokens: row.extraRemainingTokens,
          extraUsedPct: row.extraUsedPct,
          cloudTotalGb: row.cloudTotalGb,
          cloudUsedGb: row.cloudUsedGb,
          cloudBreakdown: parseJson(row.cloudBreakdown, []),
          imageFiles: row.imageFiles,
          videoFiles: row.videoFiles,
          mediaMb: row.mediaMb,
          plans: parseJson(row.plans, []),
        },
      };
    },
  }),

  saveSnapshot: defineAction({
    description: "Saves one freshly measured usage snapshot; called by the sync task after reading subscription status and disk usage.",
    request: saveRequest,
    response: z.object({ ok: z.boolean(), syncedAt: z.string(), snapshotCount: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db.insert(schema.snapshots).values({
        hasSubscription: args.hasSubscription ? 1 : 0,
        weeklyUsedPct: args.weeklyUsedPct,
        resetAt: args.resetAt,
        extraRemainingTokens: args.extraRemainingTokens,
        extraUsedPct: args.extraUsedPct,
        cloudTotalGb: args.cloudTotalGb,
        cloudUsedGb: args.cloudUsedGb,
        cloudBreakdown: JSON.stringify(args.cloudBreakdown),
        imageFiles: args.imageFiles,
        videoFiles: args.videoFiles,
        mediaMb: args.mediaMb,
        plans: JSON.stringify(args.plans),
      }).returning({ syncedAt: schema.snapshots.syncedAt });
      const all = await db.select({ id: schema.snapshots.id }).from(schema.snapshots);
      ctx.invalidateQueries();
      return {
        ok: true,
        syncedAt: (inserted[0]?.syncedAt ?? new Date()).toISOString(),
        snapshotCount: all.length,
      };
    },
  }),

  refreshUsage: defineAction({
    description: "Starts a background sync that re-reads the real subscription usage and cloud storage and saves a new snapshot.",
    request: z.object({}),
    response: z.object({ started: z.boolean(), message: z.string() }),
    async handler(ctx) {
      const result = await ctx.agent.spawnTask(
        [
          "同步「用量与账单」面板（slug: yong-liang-yu-zhang-dan）的真实数据，只做测量与回写，不要编造任何数字。无论数值与上次相比有没有变化，都必须回写一条新快照（页面靠新快照的同步时间判断刷新成功，数值不变也要写）：",
          "1. 运行 `subscription-status overview`，读出：是否有订阅、免费周额度已用百分比、重置时间（转成 ISO 带年份与 +08:00，例如 2026-01-01T00:00:00+08:00）、额外额度剩余词元数（亿×100000000）与已用百分比、可用订阅档位名称与价格（档位名称与月价原文）。",
          "2. 运行 `df -h ~` 读云空间总量与已用（GB，填数字）；运行 `du -sm ~/workspace/your_files ~/workspace/tools ~/workspace/ts-spaces ~/workspace/avatars ~/workspace/user ~/workspace/goals` 读分类占用 MB（目录不存在填 0），其余 = 已用总量换算 MB 减去分类之和（不小于 0），分类标签依次为：工作文件、工具、Space、头像资产、用户文件、目标文件、其余（系统与缓存）。",
          "3. 统计生成媒体：`find ~/workspace/avatars ~/workspace/imagine_media -type f \\( -iname '*.webp' -o -iname '*.jpg' -o -iname '*.png' \\) 2>/dev/null | wc -l` 为图片文件数，mp4/webm/mov 同理为视频文件数；`du -sm ~/workspace/avatars ~/workspace/imagine_media 2>/dev/null` 之和为 mediaMb。",
          "4. 把以上实测值通过 saveSnapshot 动作回写到该 Space，并确认返回 ok。任何一项读不到就如实填 0，不要用旧值或示例值填充，也不要因为数值没变就跳过回写。",
        ].join("\n"),
        { expectsAction: "saveSnapshot", dedupeKey: "usage-sync" },
      );
      return result.ok
        ? { started: true, message: "同步已开始，正在等待新数据落地…" }
        : { started: false, message: "同步未能启动，稍后再试。" };
    },
  }),
} satisfies ActionsModule;
