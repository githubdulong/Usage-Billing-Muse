import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq, lt } from "drizzle-orm";
import { contracts } from "@space/privileged";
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
  // One-time token refreshUsage mints for the spawned sync task, whose
  // callback runs with no viewer. The owner may omit it.
  syncToken: z.string().min(1).max(200).optional(),
});

function parseJson<T>(raw: string, fallback: T): T {
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

type SnapshotValues = z.infer<typeof saveRequest>;

/* Usage/billing data is the owner's alone. The owner's page, their Muse
   (chat or schedule delegate) arrive with viewer.isOwner true; everyone
   else — a shared connection, a share link, or a viewer-less caller —
   gets nothing and can neither read snapshots nor start a sync. The one
   viewer-less path that must write is the spawned sync task's
   saveSnapshot callback, and it proves itself with a one-time token
   refreshUsage minted for it (hash stored, single-use, 10-minute expiry)
   instead of missing-viewer being treated as authorized. */
function isOwner(ctx: Ctx): boolean {
  return ctx.viewer?.isOwner === true;
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function mintSyncToken(ctx: Ctx): Promise<string> {
  const token = crypto.randomUUID().replace(/-/g, "").slice(0, 24);
  const db = ctx.db<typeof schema>();
  await db.delete(schema.syncTokens).where(lt(schema.syncTokens.expiresAt, new Date()));
  await db.insert(schema.syncTokens).values({
    tokenHash: await hashToken(token),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
  return token;
}

async function consumeSyncToken(ctx: Ctx, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const db = ctx.db<typeof schema>();
  const tokenHash = await hashToken(token);
  const rows = await db.select().from(schema.syncTokens)
    .where(eq(schema.syncTokens.tokenHash, tokenHash)).limit(1);
  const row = rows[0];
  if (!row || row.usedAt || row.expiresAt.getTime() < Date.now()) return false;
  await db.update(schema.syncTokens).set({ usedAt: new Date() })
    .where(eq(schema.syncTokens.tokenHash, tokenHash));
  return true;
}

async function insertSnapshot(ctx: Ctx, args: SnapshotValues) {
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
    syncedAt: (inserted[0]?.syncedAt ?? new Date()).toISOString(),
    snapshotCount: all.length,
  };
}

/* Parse `subscription-status overview` output, e.g.:
   The user does not have a subscription.
   Usage: 6% of free weekly limit.
   Weekly limit resets Jan 1 at 2:18 PM +08
   额外的使用额度: 已使用 0%（剩余 308 亿个词元）
   Available subscription tiers:
   - 强力版: HKD 128.00 per month.
   Any field that cannot be read returns null — the caller then fails the
   sync honestly instead of writing guessed numbers. */
const MONTHS: Record<string, number> = {
  Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
  Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12,
};
function parseSubscription(text: string): {
  hasSubscription: boolean;
  weeklyUsedPct: number;
  resetAt: string;
  extraRemainingTokens: number;
  extraUsedPct: number;
  plans: { name: string; price: string }[];
} | null {
  const hasSubscription = !/does not have a subscription/i.test(text);
  const usage = /Usage:\s*([\d.]+)%/i.exec(text);
  const reset = /resets\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+at\s+(\d{1,2}):(\d{2})\s*(AM|PM)\s*(?:([+-]\d{2})(?::?(\d{2}))?|(UTC|GMT))/i.exec(text);
  const extra = /已使用\s*([\d.]+)%\s*[（(]\s*剩余\s*([\d,.]+)\s*(亿|万)?\s*个?词元/.exec(text)
    ?? /extra[^0-9]*([\d.]+)%[^0-9]*([\d,.]+)\s*(billion|million)?\s*tokens?\s*(?:remaining|left)/i.exec(text);
  if (!usage?.[1] || !reset || !extra?.[1] || !extra[2]) return null;
  const month = MONTHS[reset[1] ?? ""];
  if (!month) return null;
  const day = Number(reset[2]);
  let hour = Number(reset[3]) % 12;
  if ((reset[5] ?? "").toUpperCase() === "PM") hour += 12;
  const minute = Number(reset[4]);
  const offset = reset[8] ? "+00:00" : `${reset[6]}:${reset[7] ?? "00"}`;
  // Reset is within the coming week; pick the year that puts it ahead.
  const now = Date.now();
  let year = new Date(now).getUTCFullYear();
  const iso = (y: number) =>
    `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00${offset}`;
  if (new Date(iso(year)).getTime() < now - 12 * 3600 * 1000) year += 1;
  const unit = extra[3] ?? "";
  const multiplier = unit === "亿" || unit === "billion" ? 1e8 * (unit === "billion" ? 10 : 1)
    : unit === "万" ? 1e4
    : unit === "million" ? 1e6
    : 1;
  const plans: { name: string; price: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^-\s*(.+?)[:：]\s*(.+?)\.?$/.exec(line.trim());
    if (m?.[1] && m[2]) plans.push({ name: m[1].trim(), price: m[2].trim() });
  }
  return {
    hasSubscription,
    weeklyUsedPct: Math.min(100, Math.max(0, Number(usage[1]))),
    resetAt: iso(year),
    extraRemainingTokens: Math.round(Number(extra[2].replace(/,/g, "")) * multiplier),
    extraUsedPct: Math.min(100, Math.max(0, Number(extra[1]))),
    plans: plans.slice(0, 6),
  };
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
      if (!isOwner(ctx)) return { snapshot: null, snapshotCount: 0, history: [] };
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
    description: "Saves one freshly measured usage snapshot; called by the sync task with its one-time syncToken after reading subscription status and disk usage (owner may call without a token).",
    request: saveRequest,
    response: z.object({ ok: z.boolean(), syncedAt: z.string(), snapshotCount: z.number() }),
    async handler(ctx, args) {
      if (!isOwner(ctx) && !(await consumeSyncToken(ctx, args.syncToken))) {
        return { ok: false, syncedAt: new Date().toISOString(), snapshotCount: 0 };
      }
      const saved = await insertSnapshot(ctx, args);
      return { ok: true, ...saved };
    },
  }),

  refreshUsage: defineAction({
    description: "Syncs real usage: measures subscription status directly, then starts a background task that measures cloud storage/media on the host and saves the new snapshot.",
    privileged: [contracts.measureSubscription],
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      taskId: z.string().nullable(),
    }),
    async handler(ctx) {
      if (!isOwner(ctx)) {
        return { ok: false, message: "只有空间所有者能同步用量。", taskId: null };
      }
      // Subscription is measured directly (fast, deterministic parse).
      // Disk/media can only be measured by the agent task: the privileged
      // worker's filesystem is isolated (only a workspace subtree, ~3.9
      // GiB), so measuring there wrote bogus 0-value snapshots.
      const measured = await ctx.executePrivileged(contracts.measureSubscription, {});
      if (!measured.ok) {
        return { ok: false, message: `订阅实测失败：${measured.error || "未知错误"}。`, taskId: null };
      }
      const sub = parseSubscription(measured.subscriptionText);
      if (!sub) {
        return { ok: false, message: `订阅实测输出无法解析，未同步。输出：${measured.subscriptionText.slice(0, 240)}`, taskId: null };
      }
      // The task's saveSnapshot callback runs with no viewer; this
      // one-time token is its authorization (single-use, 10 min).
      const syncToken = await mintSyncToken(ctx);
      // No dedupeKey and allowParallel: with a dedupe key the daemon
      // returns a recently-finished task handle without running, and the
      // page waited on a snapshot that never came (2026-12-25, 31s+).
      const result = await ctx.agent.spawnTask(
        [
          "同步「用量与账单」面板（slug: yong-liang-yu-zhang-dan）的磁盘数据并回写一条新快照。订阅数值已实测好，直接用下面给的值，不要改、不要重测订阅：",
          `hasSubscription=${sub.hasSubscription}, weeklyUsedPct=${sub.weeklyUsedPct}, resetAt=${sub.resetAt}, extraRemainingTokens=${sub.extraRemainingTokens}, extraUsedPct=${sub.extraUsedPct}, plans=${JSON.stringify(sub.plans)}`,
          "只跑这一条命令测磁盘与媒体（不要跑其他命令、不要汇报长文）：",
          "df -k ~; du -sm ~/workspace/your_files ~/workspace/tools ~/workspace/ts-spaces ~/workspace/avatars ~/workspace/user ~/workspace/goals ~/workspace/imagine_media 2>/dev/null; find ~/workspace/avatars ~/workspace/imagine_media -type f \( -iname '*.webp' -o -iname '*.jpg' -o -iname '*.png' \) 2>/dev/null | wc -l; find ~/workspace/avatars ~/workspace/imagine_media -type f \( -iname '*.mp4' -o -iname '*.webm' -o -iname '*.mov' \) 2>/dev/null | wc -l",
          "换算：cloudTotalGb = df 的 1K-blocks / 1048576，cloudUsedGb = df 的 Used / 1048576（都保留小数，不要取整）；cloudBreakdown 依次为 工作文件=your_files、工具=tools、Space=ts-spaces、头像资产=avatars、用户文件=user、目标文件=goals 的 du MB 值（目录缺失填 0），再加 其余（系统与缓存）= max(0, cloudUsedGb*1024 − 六类之和)；imageFiles/videoFiles 为两个 find 计数；mediaMb = avatars 与 imagine_media 的 du 之和。",
          `把订阅数值与以上磁盘实测通过 saveSnapshot 动作回写，并原样带上 syncToken="${syncToken}" 参数（一次性令牌，缺了会被拒绝）。无论数值与上次相比有没有变化都必须回写（页面靠新快照判断同步成功）；读不到的磁盘项如实填 0，不要用旧值或示例值。`,
        ].join("\n"),
        { expectsAction: "saveSnapshot", allowParallel: true },
      );
      return result.ok
        ? { ok: true, message: "同步已开始，正在实测磁盘占用…", taskId: result.taskId }
        : { ok: false, message: "同步任务未能启动，稍后再试。", taskId: null };
    },
  }),

  getSyncStatus: defineAction({
    description: "Returns the lifecycle status of a sync task started by refreshUsage, so the page can fail fast instead of waiting out the timeout.",
    request: z.object({ taskId: z.string().min(1).max(200) }),
    response: z.object({
      status: z.string(),
      returnContractStatus: z.string(),
    }),
    async handler(ctx, args) {
      if (!isOwner(ctx)) return { status: "unknown", returnContractStatus: "" };
      const st = await ctx.agent.status(args.taskId);
      return {
        status: st.status,
        returnContractStatus: st.returnContractStatus ?? "",
      };
    },
  }),
  getSettings: defineAction({
    description: "Returns the owner's persisted appearance settings (language, light/dark mode, sound) from the server database.",
    request: z.object({}),
    response: z.object({
      lang: z.enum(["zh", "en"]),
      mode: z.enum(["auto", "light", "dark"]),
      sound: z.boolean(),
      persisted: z.boolean(),
      isOwner: z.boolean(),
    }),
    async handler(ctx) {
      const isOwner = ctx.viewer?.isOwner === true;
      if (!isOwner) return { lang: "zh" as const, mode: "auto" as const, sound: true, persisted: false, isOwner };
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.settings).limit(1);
      const row = rows[0];
      if (!row) return { lang: "zh" as const, mode: "auto" as const, sound: true, persisted: false, isOwner };
      return { lang: row.lang, mode: row.mode, sound: row.sound === 1, persisted: true, isOwner };
    },
  }),

  saveSettings: defineAction({
    description: "Persists the owner's appearance settings (language, light/dark mode, sound) to the server database; owner only.",
    request: z.object({
      lang: z.enum(["zh", "en"]),
      mode: z.enum(["auto", "light", "dark"]),
      sound: z.boolean(),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      if (ctx.viewer?.isOwner !== true) {
        return { ok: false, message: "只有空间所有者能修改设置。" };
      }
      const db = ctx.db<typeof schema>();
      const values = { id: 1, lang: args.lang, mode: args.mode, sound: args.sound ? 1 : 0, updatedAt: new Date() };
      await db.insert(schema.settings).values(values)
        .onConflictDoUpdate({ target: schema.settings.id, set: values });
      ctx.invalidateQueries();
      return { ok: true, message: "设置已保存。" };
    },
  }),
} satisfies ActionsModule;
