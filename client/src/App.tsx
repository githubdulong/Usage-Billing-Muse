import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type Usage = ApiResponse<typeof api, "getUsage">;
type Snapshot = NonNullable<Usage["snapshot"]>;
type HistoryPoint = Usage["history"][number];
type Lang = "zh" | "en";
type ModePref = "auto" | "light" | "dark";

/* iOS system colors, one per storage category (light / dark variants),
   like the iPhone Storage breakdown. Keyed by label so a category keeps
   its color regardless of size ranking; unknown labels take the spare
   palette in order. */
const CLOUD_LABEL_COLORS: Record<string, [string, string]> = {
  "其余（系统与缓存）": ["#5856d6", "#5e5ce6"], // indigo
  "工作文件": ["#007aff", "#0a84ff"], // blue
  "工具": ["#34c759", "#30d158"], // green
  "Space": ["#ff9500", "#ff9f0a"], // orange
  "头像资产": ["#af52de", "#bf5af2"], // purple
  "用户文件": ["#ff2d55", "#ff375f"], // pink
  "目标文件": ["#30b0c7", "#40c8e0"], // teal
};
const CLOUD_SPARE_COLORS: [string, string][] = [
  ["#ff3b30", "#ff453a"], // red
  ["#ffcc00", "#ffd60a"], // yellow
  ["#00c7be", "#66d4cf"], // mint
  ["#a2845e", "#ac8e68"], // brown
  ["#8e8e93", "#98989f"], // gray
];
function cloudColor(label: string, spareIndex: number, dark: boolean): string {
  const pair: [string, string] = CLOUD_LABEL_COLORS[label] ?? CLOUD_SPARE_COLORS[spareIndex % CLOUD_SPARE_COLORS.length] ?? ["#8e8e93", "#98989f"];
  return dark ? pair[1] : pair[0];
}
const SYNC_TIMEOUT_MS = 90 * 1000;
const PULL_THRESHOLD = 52;

/* ---------- local prefs (this device only) ---------- */
function loadPref<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const v = localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch { return fallback; }
}
function savePref(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

/* ---------- formatting ---------- */
function trim(v: number): string {
  return (Math.round(v * 10) / 10).toString().replace(/\.0$/, "");
}
function trim2(v: number): string {
  return (Math.round(v * 100) / 100).toString().replace(/(\.\d)0$/, "$1").replace(/\.0+$/, "");
}
function fmtTokens(n: number, lang: Lang): string {
  if (n === 0) return "0";
  if (lang === "en") {
    if (Math.abs(n) >= 1e9) return `${trim2(n / 1e9)}B`;
    if (Math.abs(n) >= 1e6) return `${trim2(n / 1e6)}M`;
    if (Math.abs(n) >= 1e3) return `${trim(n / 1e3)}K`;
    return n.toLocaleString("en-US");
  }
  if (Math.abs(n) >= 1e8) return `${trim2(n / 1e8)} 亿`;
  if (Math.abs(n) >= 1e4) return `${trim(n / 1e4)} 万`;
  return n.toLocaleString("zh-CN");
}
function fmtMb(mb: number): string {
  if (Math.abs(mb) >= 1024) return `${trim2(mb / 1024)} GB`;
  if (Math.abs(mb) >= 1) return `${trim(mb)} MB`;
  return `${Math.round(mb * 1024)} KB`;
}
function signed(text: string, delta: number, lang: Lang): string {
  if (delta === 0) return lang === "en" ? "No change" : "无变化";
  return `${delta > 0 ? "+" : "−"}${text}`;
}
function localeOf(lang: Lang): string { return lang === "en" ? "en-US" : "zh-CN"; }
function fmtDateTime(iso: string, lang: Lang, withSeconds = false): string {
  return new Date(iso).toLocaleString(localeOf(lang), {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" as const } : {}),
    timeZone: "Asia/Shanghai",
  });
}
function fmtTime(iso: string, lang: Lang): string {
  return new Date(iso).toLocaleTimeString(localeOf(lang), { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" });
}

/* ---------- strings ---------- */
const zh = {
  snapshots: (n: number) => `共 ${n} 条快照`,
  pullToRefresh: "下拉刷新",
  releaseToRefresh: "松开刷新",
  refresh: "刷新",
  refreshingBtn: (s: number) => `同步中 ${s}s`,
  refreshAria: "立即刷新",
  loading: "加载中…",
  loadFail: "加载失败，点「刷新」或下拉重试。",
  noData: "暂无数据",
  noDataBody: "首次同步正在进行，新快照落地后这里会显示真实用量。",
  waitingAuto: "正在自动同步，新数据落地后自动更新…",
  waitingManual: "正在同步，新数据落地后自动更新…",
  waitingStarted: "正在实测订阅额度与磁盘占用，新数据落地后自动更新…",
  waited: (s: number) => `（已等待 ${s} 秒）`,
  syncDone: (d: string) => `同步完成 · ${d}`,
  syncSameValues: "数值与上次相同，同步时间已更新",
  startFailSuffix: "下方仍是上次同步的数据。",
  startError: "同步失败，下方仍是上次同步的数据，点「刷新」或下拉可重试。",
  taskFailed: "同步任务失败，下方仍是上次同步的数据，点「刷新」或下拉可重试。",
  timeout: (d: string | null) => `同步超时：90 秒内没等到新快照，下方仍是${d ? ` ${d}` : "旧"}的数据。点「刷新」或下拉可重试，每小时自动同步也会继续。`,
  deltaCloud: "云空间",
  deltaExtra: "额外额度",
  deltaImages: "图片文件",
  deltaVideos: "视频文件",
  files: (n: number) => `${n} 个`,
  weeklyTitle: "本周剩余用量",
  usedUp: "本周已用完",
  almostOut: "快用完了",
  plenty: "额度充足",
  weeklyAria: (p: string) => `本周剩余 ${p}%`,
  subRemaining: "订阅额度 · 还剩",
  freeRemaining: "免费周额度 · 还剩",
  resetAt: (d: string) => `${d} 重置`,
  countdownPrefix: "还有",
  resetPassed: "已到重置时间，等待下次同步确认",
  countdown: (d: number, h: number, m: number) => (d > 0 ? `${d} 天 ${h} 小时 ${m} 分钟` : `${h} 小时 ${m} 分钟`),
  used: "已用",
  remaining: "剩余",
  subStatus: "订阅状态",
  subOn: "已开通订阅",
  subOff: "未开通 · 用免费周额度",
  plans: "可用档位",
  extraTitle: "额外额度",
  usedPct: (p: string) => `已用 ${p}%`,
  tokenRemaining: "token 剩余",
  exactRemaining: "精确剩余",
  usedRatio: "已用比例",
  vsLastSync: (time: string) => `较上次同步（${time}）`,
  vsLast: "较上次",
  extraBarAria: (p: number) => `额外额度已用 ${p}%`,
  deltaTitle: "变化明细",
  deltaOnlyOne: "目前只有一条快照，下次同步后这里会显示各项较上次的变化。",
  item: "项目",
  vsPrev: "较上次",
  near24h: "近 24 小时",
  sinceFirst: (d: string) => `自 ${d} 首条快照`,
  rowCloud: "云空间已用",
  rowExtra: "额外额度剩余",
  rowWeekly: "周额度已用",
  rowImages: "图片文件",
  rowVideos: "视频文件",
  rowMedia: "媒体占用",
  pp: (v: string) => `${v} 个百分点`,
  deltaNote: "变化由真实快照相减得出；每小时自动同步一条，手动刷新也会加一条。",
  historyTitle: "同步历史趋势",
  metricCloud: "云空间已用",
  metricWeekly: "周额度已用",
  metricExtra: "额外额度",
  metricMedia: "媒体文件",
  metricGroupAria: "趋势指标",
  historyTooFew: "快照还太少，积累两次同步后这里会画出真实趋势。",
  chartAria: (label: string) => `${label}历史柱状图`,
  vsPrevPoint: "较前一条",
  latest: "最新",
  min: "最低",
  max: "最高",
  avg: "平均",
  historyNote: (n: number, from: string, to: string) => `共 ${n} 个真实同步点（${from} 至 ${to}），点柱子查看单点；柱高按本段最低–最高缩放，数值以标注为准。`,
  cloudTitle: "云空间",
  cloudRemaining: "还剩",
  cloudUsedOf: (used: string, total: string, pct: string) => `已用 ${used} GiB / 总量 ${total} GiB（${pct}%）`,
  cloudAria: (p: string) => `云空间已用 ${p}%`,
  cloudNote: "百分比为占已用空间的比例；分类为磁盘实测，「其余」为总量减分类之和。",
  mediaTitle: "生成媒体文件",
  images: "图片文件",
  videos: "视频文件",
  totalFiles: "文件合计",
  mediaSize: "占用空间",
  avgPerFile: "平均每文件",
  mediaNote: "为本地头像资产与生成媒体目录的实测文件数和占用，不代表生成次数；无独立生图/生视频计费台账。",
  settingsTitle: "外观",
  appearance: "明亮 / 暗黑",
  auto: "自动",
  light: "浅色",
  dark: "深色",
  autoNow: (isDark: boolean) => `跟随系统 · 当前${isDark ? "深色" : "浅色"}`,
  language: "语言",
  sound: "轻音效",
  footer1: (n: number) => `数据口径：周额度、额外额度与档位价来自订阅状态实测；云空间与生成媒体来自磁盘实测；变化与趋势由 ${n} 条真实同步快照相减得出。无独立 token 明细台账，今日用量与对话/Space 分类拆分无法提供，不用示例数填充。`,
  footer2: (sub: boolean) => `刷新方式：打开时自动同步一次，页面开着每 15 分钟自动同步，每小时静默同步一次，也可点主卡右上角「刷新」或下拉刷新；同步只在新快照落地后才报完成，90 秒未落地会明确报超时。当前${sub ? "已开通订阅" : "未开通订阅，用免费周额度"}，额外额度单独计。外观、语言与音效保存在服务端，重开不丢。`,
};
type Str = typeof zh;
const en: Str = {
  snapshots: (n) => `${n} snapshots`,
  pullToRefresh: "Pull to refresh",
  releaseToRefresh: "Release to refresh",
  refresh: "Refresh",
  refreshingBtn: (s) => `Syncing ${s}s`,
  refreshAria: "Refresh now",
  loading: "Loading…",
  loadFail: "Failed to load. Tap Refresh or pull down to retry.",
  noData: "No data yet",
  noDataBody: "The first sync is running; real usage will appear once the snapshot lands.",
  waitingAuto: "Auto-syncing; this page updates when the new snapshot lands…",
  waitingManual: "Syncing; this page updates when the new snapshot lands…",
  waitingStarted: "Measuring subscription quota and disk usage; this page updates when the new snapshot lands…",
  waited: (s) => ` (waited ${s}s)`,
  syncDone: (d) => `Sync complete · ${d}`,
  syncSameValues: "Values unchanged; sync time updated",
  startFailSuffix: "Showing the last synced data below.",
  startError: "Sync failed. Showing the last synced data below; tap Refresh or pull down to retry.",
  taskFailed: "Sync task failed. Showing the last synced data below; tap Refresh or pull down to retry.",
  timeout: (d) => `Sync timed out: no new snapshot within 90 seconds. Below is still ${d ? `the ${d}` : "the old"} data. Tap Refresh or pull down to retry; the hourly auto-sync keeps running.`,
  deltaCloud: "Cloud storage",
  deltaExtra: "Extra credit",
  deltaImages: "Image files",
  deltaVideos: "Video files",
  files: (n) => `${n}`,
  weeklyTitle: "Weekly quota remaining",
  usedUp: "Used up this week",
  almostOut: "Almost out",
  plenty: "Plenty left",
  weeklyAria: (p) => `${p}% of weekly quota remaining`,
  subRemaining: "Subscription quota · remaining",
  freeRemaining: "Free weekly quota · remaining",
  resetAt: (d) => `Resets ${d}`,
  countdownPrefix: "in",
  resetPassed: "Reset time reached; waiting for the next sync to confirm",
  countdown: (d, h, m) => (d > 0 ? `${d}d ${h}h ${m}m` : `${h}h ${m}m`),
  used: "Used",
  remaining: "Remaining",
  subStatus: "Subscription",
  subOn: "Subscribed",
  subOff: "Not subscribed · free weekly quota",
  plans: "Available plans",
  extraTitle: "Extra credit",
  usedPct: (p) => `${p}% used`,
  tokenRemaining: "tokens remaining",
  exactRemaining: "Exact remaining",
  usedRatio: "Used",
  vsLastSync: (time) => `Since last sync (${time})`,
  vsLast: "since last",
  extraBarAria: (p) => `Extra credit ${p}% used`,
  deltaTitle: "What changed",
  deltaOnlyOne: "Only one snapshot so far; changes since the previous sync will show here after the next sync.",
  item: "Item",
  vsPrev: "Since prev",
  near24h: "Last 24h",
  sinceFirst: (d) => `Since first snapshot ${d}`,
  rowCloud: "Cloud used",
  rowExtra: "Extra credit left",
  rowWeekly: "Weekly quota used",
  rowImages: "Image files",
  rowVideos: "Video files",
  rowMedia: "Media size",
  pp: (v) => `${v} pts`,
  deltaNote: "Changes are differences between real snapshots; one is added every hour and on each manual refresh.",
  historyTitle: "Sync history",
  metricCloud: "Cloud used",
  metricWeekly: "Weekly used",
  metricExtra: "Extra credit",
  metricMedia: "Media files",
  metricGroupAria: "Trend metric",
  historyTooFew: "Too few snapshots yet; the real trend will be drawn after two syncs.",
  chartAria: (label) => `${label} history chart`,
  vsPrevPoint: "vs previous point",
  latest: "Latest",
  min: "Min",
  max: "Max",
  avg: "Avg",
  historyNote: (n, from, to) => `${n} real sync points (${from} to ${to}); tap a bar for a single point. Bar heights scale to this range's min–max; trust the labels.`,
  cloudTitle: "Cloud storage",
  cloudRemaining: "Remaining",
  cloudUsedOf: (used, total, pct) => `${used} GiB used of ${total} GiB (${pct}%)`,
  cloudAria: (p) => `Cloud storage ${p}% used`,
  cloudNote: "Percentages are shares of used space; categories are measured on disk, “the rest” is the total minus the categories.",
  mediaTitle: "Generated media files",
  images: "Image files",
  videos: "Video files",
  totalFiles: "Total files",
  mediaSize: "Size on disk",
  avgPerFile: "Average per file",
  mediaNote: "Measured file counts and size in the local avatar and generated-media folders; not a generation count. There is no separate image/video billing ledger.",
  settingsTitle: "Appearance",
  appearance: "Light / dark",
  auto: "Auto",
  light: "Light",
  dark: "Dark",
  autoNow: (isDark) => `Follows system · currently ${isDark ? "dark" : "light"}`,
  language: "Language",
  sound: "Soft sound",
  footer1: (n) => `How to read this: weekly quota, extra credit and plan prices come from measured subscription status; cloud storage and generated media from measured disk usage; changes and trends are differences across ${n} real sync snapshots. There is no separate token ledger, so today's usage and chat/Space splits can't be provided and are never filled with sample numbers.`,
  footer2: (sub) => `Refreshing: opening the page auto-syncs once, an open page auto-syncs every 15 minutes, a silent sync runs hourly, and you can tap Refresh on the main card or pull down to refresh; a sync only reports done once a new snapshot lands, and reports a timeout after 90 seconds. Currently ${sub ? "subscribed" : "not subscribed, on the free weekly quota"}; extra credit is counted separately. Appearance, language and sound are stored on the server and survive reopening.`,
};
const STR: Record<Lang, Str> = { zh, en };

let audioCtx: AudioContext | null = null;
function blip(enabled: boolean) {
  if (!enabled) return;
  try {
    audioCtx ??= new AudioContext();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.04, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.12);
    o.connect(g).connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + 0.12);
  } catch { /* sound is optional */ }
}

type SyncDeltas = { cloudMb: number; extra: number; img: number; vid: number };
/* show=false: silent auto-sync — the status row only appears for
   pull/manual refresh (and for failures), then auto-hides. */
type SyncState =
  | { kind: "idle" }
  | { kind: "waiting"; code: "auto" | "manual" | "started"; show: boolean }
  | { kind: "success"; at: string; deltas: SyncDeltas | null; show: boolean }
  | { kind: "error"; code: "startFail" | "startError" | "timeout" | "taskFailed"; serverMsg?: string; at?: string | null; show: boolean };

function syncText(sync: Exclude<SyncState, { kind: "idle" }>, t: Str, lang: Lang): string {
  if (sync.kind === "waiting") {
    return sync.code === "auto" ? t.waitingAuto : sync.code === "started" ? t.waitingStarted : t.waitingManual;
  }
  if (sync.kind === "error") {
    if (sync.code === "startFail") return `${sync.serverMsg ?? ""}${t.startFailSuffix}`;
    if (sync.code === "startError") return t.startError;
    if (sync.code === "taskFailed") return t.taskFailed;
    return t.timeout(sync.at ? fmtDateTime(sync.at, lang, true) : null);
  }
  const parts: string[] = [];
  const d = sync.deltas;
  if (d) {
    if (Math.abs(d.cloudMb) >= 1) parts.push(`${t.deltaCloud} ${signed(fmtMb(Math.abs(d.cloudMb)), d.cloudMb, lang)}`);
    if (d.extra !== 0) parts.push(`${t.deltaExtra} ${signed(fmtTokens(Math.abs(d.extra), lang), d.extra, lang)}`);
    if (d.img !== 0) parts.push(`${t.deltaImages} ${signed(t.files(Math.abs(d.img)), d.img, lang)}`);
    if (d.vid !== 0) parts.push(`${t.deltaVideos} ${signed(t.files(Math.abs(d.vid)), d.vid, lang)}`);
  }
  return `${t.syncDone(fmtDateTime(sync.at, lang, true))} · ${parts.length ? parts.join(lang === "en" ? ", " : "、") : t.syncSameValues}`;
}

/* iOS activity indicator: 12 spokes fading around the circle. While
   pulling it rotates with the drag; while syncing it steps around. */
function PullSpinner({ progress, spinning }: { progress: number; spinning: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0"
      style={spinning
        ? { animation: "ptr-spin 0.9s steps(12) infinite" }
        : { transform: `rotate(${progress * 270}deg)` }}>
      <style>{"@keyframes ptr-spin { to { transform: rotate(360deg); } }"}</style>
      {Array.from({ length: 12 }, (_, i) => (
        <line key={i} x1="12" y1="2.5" x2="12" y2="6.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"
          opacity={0.12 + (i / 11) * 0.88} transform={`rotate(${i * 30} 12 12)`} />
      ))}
    </svg>
  );
}

export function App() {
  const [sound, setSound] = useState(() => loadPref("usage-sound", "on", ["on", "off"] as const) === "on");
  const [sync, setSync] = useState<SyncState>({ kind: "idle" });
  const [now, setNow] = useState(() => Date.now());
  const [lang, setLang] = useState<Lang>(() => loadPref("usage-lang", "zh", ["zh", "en"] as const));
  const [modePref, setModePref] = useState<ModePref>(() => loadPref("usage-appearance", "auto", ["auto", "light", "dark"] as const));
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const autoRefreshed = useRef(false);
  const syncBase = useRef<{ syncedAt: string | null; count: number; startedAt: number; auto: boolean; taskId: string | null } | null>(null);
  // Pull-to-refresh: distance the indicator is pulled open, in px.
  const [pullY, setPullY] = useState(0);
  const [pulling, setPulling] = useState(false);
  const pullYRef = useRef(0);
  const waiting = sync.kind === "waiting";
  const t = STR[lang];
  const dark = modePref === "auto" ? systemDark : modePref === "dark";
  const accent = dark ? "#0a84ff" : "#007aff";
  const accentText = "#ffffff";

  // Settings persist in the server DB (owner-only); localStorage is only
  // a first-paint cache so reopening never flashes or loses them.
  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.getSettings({}),
    staleTime: Infinity,
  });
  const saveSettings = useMutation({
    mutationFn: (v: { lang: Lang; mode: ModePref; sound: boolean }) => api.saveSettings(v),
  });
  const settingsApplied = useRef(false);
  useEffect(() => {
    const data = settingsQuery.data;
    if (!data || settingsApplied.current) return;
    settingsApplied.current = true;
    if (data.persisted) {
      setLang(data.lang);
      setModePref(data.mode);
      setSound(data.sound);
    } else if (data.isOwner) {
      // First run: seed the server with the current local prefs.
      saveSettings.mutate({ lang, mode: modePref, sound });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsQuery.data]);
  useEffect(() => {
    savePref("usage-lang", lang);
    savePref("usage-appearance", modePref);
    savePref("usage-sound", sound ? "on" : "off");
    if (settingsApplied.current && settingsQuery.data?.isOwner) {
      saveSettings.mutate({ lang, mode: modePref, sound });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, modePref, sound]);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // While a sync is in flight, poll every 2s until the new snapshot lands;
  // otherwise refresh once a minute so the hourly cron shows up on its own.
  const usage = useQuery({
    queryKey: ["usage"],
    queryFn: () => api.getUsage({}),
    refetchInterval: waiting ? 2000 : 60000,
    refetchOnWindowFocus: true,
  });
  const snap = usage.data?.snapshot ?? null;
  const history = useMemo(() => usage.data?.history ?? [], [usage.data]);
  const snapshotCount = usage.data?.snapshotCount ?? 0;

  const queryClient = useQueryClient();
  const refresh = useMutation({
    mutationFn: () => api.refreshUsage({}),
    onSuccess: (r) => {
      if (!r.ok) {
        // Subscription measurement or task start failed: say so at once
        // and give the button back, auto or manual.
        syncBase.current = null;
        setSync({ kind: "error", code: "startFail", serverMsg: r.message, show: true });
        return;
      }
      if (syncBase.current) syncBase.current.taskId = r.taskId;
      setSync((prev) => prev.kind === "waiting" ? { ...prev, code: "started" } : prev);
    },
    onError: () => {
      syncBase.current = null;
      setSync({ kind: "error", code: "startError", show: true });
    },
  });

  function startSync(auto: boolean) {
    if (waiting || refresh.isPending) return;
    syncBase.current = { syncedAt: snap?.syncedAt ?? null, count: snapshotCount, startedAt: Date.now(), auto, taskId: null };
    setSync({ kind: "waiting", code: auto ? "auto" : "manual", show: !auto });
    refresh.mutate();
  }

  // Pull-to-refresh: dragging down from the very top opens the indicator
  // with iOS-style resistance; releasing past the threshold syncs. Native
  // listeners because touchmove must be non-passive to stop the shell's
  // own overscroll from fighting the gesture.
  useEffect(() => {
    let startY: number | null = null;
    const atTop = (target: EventTarget | null): boolean => {
      if (window.scrollY > 0) return false;
      let el = target instanceof Element ? target : null;
      while (el && el !== document.body) {
        if (el.scrollHeight > el.clientHeight && el.scrollTop > 0) return false;
        el = el.parentElement;
      }
      return (document.scrollingElement?.scrollTop ?? 0) <= 0;
    };
    const setPull = (y: number) => { pullYRef.current = y; setPullY(y); };
    const onStart = (e: TouchEvent) => {
      startY = !waiting && e.touches.length === 1 && atTop(e.target)
        ? (e.touches[0]?.clientY ?? null)
        : null;
    };
    const onMove = (e: TouchEvent) => {
      if (startY === null || waiting) return;
      const dy = (e.touches[0]?.clientY ?? startY) - startY;
      if (dy <= 0) { setPull(0); setPulling(false); return; }
      if (!atTop(e.target)) { startY = null; setPull(0); setPulling(false); return; }
      e.preventDefault();
      setPulling(true);
      setPull(Math.min(96, dy * 0.55));
    };
    const onEnd = () => {
      const shouldSync = startY !== null && pullYRef.current >= PULL_THRESHOLD;
      startY = null;
      setPulling(false);
      setPull(0);
      if (shouldSync) { blip(sound); startSync(false); }
    };
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onEnd);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, sound, snap?.syncedAt, snapshotCount]);

  // Tick for the countdown / relative time; every second while waiting so
  // the elapsed counter and timeout stay honest.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), waiting ? 1000 : 30000);
    return () => clearInterval(timer);
  }, [waiting]);

  // Auto-sync once on open (skipped if a snapshot landed within the last
  // 5 minutes — reopening the page must not spin every time), then keep
  // an open page fresh: auto-sync again whenever data passes 15 minutes.
  useEffect(() => {
    if (autoRefreshed.current || usage.isPending || usage.error) return;
    autoRefreshed.current = true;
    const justSynced = snap && Date.now() - new Date(snap.syncedAt).getTime() < 5 * 60 * 1000;
    if (!justSynced) startSync(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usage.isPending, usage.error, snap?.syncedAt]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (waiting || document.visibilityState !== "visible" || !snap) return;
      if (Date.now() - new Date(snap.syncedAt).getTime() > 15 * 60 * 1000) startSync(true);
    }, 60 * 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, snap?.syncedAt, snapshotCount]);

  // A sync only counts as done when a genuinely newer snapshot appears.
  useEffect(() => {
    if ((sync.kind !== "waiting" && sync.kind !== "error") || !snap || !syncBase.current) return;
    const base = syncBase.current;
    const arrived = snapshotCount > base.count
      || (base.syncedAt !== null && snap.syncedAt > base.syncedAt)
      || (base.syncedAt === null && snapshotCount > 0);
    if (!arrived) return;
    const prev = history.length >= 2 ? history[history.length - 2] : undefined;
    setSync({
      kind: "success",
      show: !base.auto,
      at: snap.syncedAt,
      deltas: prev ? {
        cloudMb: (snap.cloudUsedGb - prev.cloudUsedGb) * 1024,
        extra: snap.extraRemainingTokens - prev.extraRemainingTokens,
        img: snap.imageFiles - prev.imageFiles,
        vid: snap.videoFiles - prev.videoFiles,
      } : null,
    });
    syncBase.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap?.syncedAt, snapshotCount]);

  // Never pretend: if no new snapshot lands in 90 seconds, say so and
  // hand the button back. A late snapshot still flips this to success.
  useEffect(() => {
    if (!waiting || !syncBase.current) return;
    if (now - syncBase.current.startedAt > SYNC_TIMEOUT_MS) {
      setSync({ kind: "error", code: "timeout", at: snap?.syncedAt ?? null, show: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, waiting]);

  // Fail fast: if the sync task dies or ends without writing a snapshot,
  // report it immediately instead of waiting out the 90s timeout.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      const taskId = syncBase.current?.taskId;
      if (!taskId) return;
      void api.getSyncStatus({ taskId }).then((st) => {
        if (!syncBase.current || syncBase.current.taskId !== taskId) return;
        if (st.status === "failed" || (st.status === "completed" && st.returnContractStatus === "unsatisfied")) {
          syncBase.current = null;
          setSync({ kind: "error", code: "taskFailed", show: true });
        } else if (st.status === "completed") {
          void queryClient.invalidateQueries({ queryKey: ["usage"] });
        }
      }).catch(() => { /* status poll is best-effort; timeout backstops */ });
    }, 4000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  // Status row auto-hides a few seconds after the result lands.
  useEffect(() => {
    if ((sync.kind !== "success" && sync.kind !== "error") || !sync.show) return;
    const timer = setTimeout(() => setSync({ kind: "idle" }), sync.kind === "success" ? 4000 : 8000);
    return () => clearTimeout(timer);
  }, [sync]);

  const cardStyle: React.CSSProperties = { background: dark ? "#1c1c1e" : "#ffffff" };
  const elapsedSec = waiting && syncBase.current ? Math.floor((now - syncBase.current.startedAt) / 1000) : 0;
  const pageBg = dark ? "#000000" : "#f2f2f7";
  const vars = {
    "--ink": dark ? "#f5f5f7" : "#1c1c1e",
    "--sub": dark ? "#d1d1d6" : "#3a3a3c",
    "--dim2": dark ? "#98989f" : "#8e8e93",
    "--chip": dark ? "#2c2c2e" : "#f2f2f7",
    "--chip-strong": dark ? "#3a3a3c" : "#e5e5ea",
    "--ring": dark ? "#2c2c2e" : "#e5e5ea",
    "--line": dark ? "#38383a" : "#e5e5ea",
    "--track": dark ? "#2c2c2e" : "#e5e5ea",
    "--accent": accent,
    colorScheme: dark ? "dark" : "light",
  } as React.CSSProperties;

  return (
    <div className="min-h-screen text-[var(--ink)]" style={{ ...vars, background: pageBg }}>
      <SafeAreaTopScrim backgroundColor="transparent" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-10 pt-1">
        {/* Pull-to-refresh indicator: opens with the drag, spinner turns
            with pull distance, snaps shut on release. */}
        <div aria-hidden="true" className="flex items-center justify-center gap-2 overflow-hidden text-[13px] text-[var(--dim2)]"
          style={{
            height: pullY,
            opacity: Math.min(1, pullY / 36),
            transition: pulling ? "none" : "height 0.25s ease, opacity 0.25s ease",
          }}>
          <PullSpinner progress={Math.min(1, pullY / PULL_THRESHOLD)} spinning={false} />
          <span>{pullY >= PULL_THRESHOLD ? t.releaseToRefresh : t.pullToRefresh}</span>
        </div>

        {/* 状态行：平时收起不占位。下拉/点刷新时展开显示进度与结果，
            完成几秒后自动收起；自动同步静默进行，只有失败才露面。 */}
        <div aria-hidden={!(sync.kind !== "idle" && sync.show)}
          className="grid transition-[grid-template-rows,opacity,margin] duration-300 ease-out"
          style={{
            gridTemplateRows: sync.kind !== "idle" && sync.show ? "1fr" : "0fr",
            opacity: sync.kind !== "idle" && sync.show ? 1 : 0,
            marginBottom: sync.kind !== "idle" && sync.show ? 12 : 0,
          }}>
          <div className="overflow-hidden">
            <div
              role={sync.kind === "error" ? "alert" : "status"}
              className="flex min-h-10 items-center gap-2 px-1 text-[13px] leading-5 tabular-nums"
              style={{
                color: sync.kind === "success"
                  ? (dark ? "#30d158" : "#248a3d")
                  : sync.kind === "error"
                    ? (dark ? "#ff453a" : "#d70015")
                    : "var(--dim2)",
              }}
            >
              {waiting
                ? <PullSpinner progress={1} spinning />
                : <span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full"
                    style={{ background: sync.kind === "error" ? "#ff3b30" : "#34c759" }} />}
              <span className="min-w-0 flex-1">
                {sync.kind === "waiting"
                  ? `${syncText(sync, t, lang)}${t.waited(elapsedSec)}`
                  : sync.kind === "idle" ? "" : syncText(sync, t, lang)}
              </span>
              {snapshotCount > 0 && <span className="shrink-0 text-[var(--dim2)]">{t.snapshots(snapshotCount)}</span>}
            </div>
          </div>
        </div>

        {usage.isPending && <p className="py-16 text-center text-[var(--sub)]">{t.loading}</p>}
        {usage.error && (
          <div className="flex flex-col items-center gap-4 py-16">
            <p className="text-center text-[#ff453a]">{t.loadFail}</p>
            <RefreshCapsule t={t} waiting={waiting} elapsedSec={elapsedSec}
              onRefresh={() => { blip(sound); startSync(false); }} />
          </div>
        )}
        {!usage.isPending && !usage.error && !snap && (
          <section className="rounded-[20px] border border-[var(--ring)] p-5" style={cardStyle}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[17px] font-semibold">{t.noData}</h2>
              <RefreshCapsule t={t} waiting={waiting} elapsedSec={elapsedSec}
                onRefresh={() => { blip(sound); startSync(false); }} />
            </div>
            <p className="mt-2 text-sm text-[var(--sub)]">{t.noDataBody}</p>
          </section>
        )}

        {snap && (
          <div className="flex flex-col gap-4">
            <WeeklyCard snap={snap} cardStyle={cardStyle} now={now} t={t} lang={lang}
              waiting={waiting} elapsedSec={elapsedSec}
              onRefresh={() => { blip(sound); startSync(false); }} />
            <ExtraCard snap={snap} history={history} cardStyle={cardStyle} t={t} lang={lang} />
            <DeltaCard history={history} cardStyle={cardStyle} now={now} t={t} lang={lang} />
            <HistoryCard history={history} cardStyle={cardStyle} sound={sound} t={t} lang={lang} dark={dark} />
            <CloudCard snap={snap} history={history} cardStyle={cardStyle} t={t} lang={lang} dark={dark} />
            <MediaCard snap={snap} history={history} cardStyle={cardStyle} t={t} lang={lang} />
            <SettingsCard
              cardStyle={cardStyle} t={t} lang={lang} setLang={setLang}
              sound={sound} setSound={setSound}
              accent={accent} accentText={accentText}
              modePref={modePref} setModePref={setModePref} dark={dark}
            />
            <Footer snap={snap} snapshotCount={snapshotCount} t={t} />
          </div>
        )}
      </main>
    </div>
  );
}

function Card({ cardStyle, title, right, children }: { cardStyle: React.CSSProperties; title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-[20px] border border-[var(--ring)] p-5" style={cardStyle}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-[17px] font-semibold">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

function Row({ label, value, strong = false }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-t border-[var(--line)] py-2 text-[15px] first:border-t-0">
      <span className="shrink-0 text-[var(--dim2)]">{label}</span>
      <span className={`text-right tabular-nums ${strong ? "font-medium" : ""}`}>{value}</span>
    </div>
  );
}

/* Red → orange → yellow → green along the arc, like the SideStore widget:
   color is keyed to the absolute percentage position, so a short arc stays
   in the red/orange end and a nearly-full one reaches green. */
const RING_STOPS: [number, [number, number, number]][] = [
  [0, [255, 59, 48]],
  [0.3, [255, 149, 0]],
  [0.55, [255, 204, 0]],
  [0.78, [126, 211, 33]],
  [1, [52, 199, 89]],
];
function ringColor(t: number): string {
  const clamped = Math.min(1, Math.max(0, t));
  for (let i = 1; i < RING_STOPS.length; i++) {
    const [t1, c1] = RING_STOPS[i] as [number, [number, number, number]];
    const [t0, c0] = RING_STOPS[i - 1] as [number, [number, number, number]];
    if (clamped <= t1) {
      const k = t1 === t0 ? 0 : (clamped - t0) / (t1 - t0);
      const mix = c0.map((v, j) => Math.round(v + ((c1[j] ?? v) - v) * k));
      return `rgb(${mix[0]},${mix[1]},${mix[2]})`;
    }
  }
  return "rgb(52,199,89)";
}

/* Small light-gray capsule refresh, same compact size as the WorkBuddy
   panel's main card (~73×32). While syncing it shows the spinning icon
   plus elapsed seconds only, inside the same fixed size. */
function RefreshCapsule({ t, waiting, elapsedSec, onRefresh }: { t: Str; waiting: boolean; elapsedSec: number; onRefresh: () => void }) {
  return (
    <button type="button" aria-label={waiting ? t.refreshingBtn(elapsedSec) : t.refreshAria} disabled={waiting} onClick={onRefresh}
      className="flex h-8 w-[73px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full bg-[var(--chip)] text-[13px] font-medium tabular-nums text-[var(--ink)] disabled:opacity-70">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
        className={waiting ? "animate-spin" : undefined}>
        <polyline points="23 4 23 10 17 10" />
        <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
      </svg>
      {waiting ? `${elapsedSec}s` : t.refresh}
    </button>
  );
}

function WeeklyCard({ snap, cardStyle, now, t, lang, waiting, elapsedSec, onRefresh }: {
  snap: Snapshot; cardStyle: React.CSSProperties; now: number; t: Str; lang: Lang;
  waiting: boolean; elapsedSec: number; onRefresh: () => void;
}) {
  const remaining = Math.max(0, 100 - snap.weeklyUsedPct);
  const reset = new Date(snap.resetAt);
  const diffMs = reset.getTime() - now;
  const countdown = diffMs <= 0
    ? t.resetPassed
    : `${t.countdownPrefix} ${t.countdown(Math.floor(diffMs / 86400000), Math.floor((diffMs % 86400000) / 3600000), Math.floor((diffMs % 3600000) / 60000))}`;
  const r = 36, c = 2 * Math.PI * r;
  const low = remaining <= 20;
  const statusColor = low ? "#ff3b30" : "#248a3d";
  // Gradient arc drawn as short segments; pointer dot sits at the arc end.
  const frac = remaining / 100;
  const segments = 72;
  const endAngle = (-90 + frac * 360) * (Math.PI / 180);
  const dotX = 44 + r * Math.cos(endAngle);
  const dotY = 44 + r * Math.sin(endAngle);
  const endColor = ringColor(frac);
  return (
    <Card cardStyle={cardStyle} title={t.weeklyTitle}
      right={<RefreshCapsule t={t} waiting={waiting} elapsedSec={elapsedSec} onRefresh={onRefresh} />}>
      <div className="flex items-center gap-5">
        <div className="relative shrink-0" role="img" aria-label={t.weeklyAria(trim(remaining))}>
          <svg width="88" height="88" viewBox="0 0 88 88" style={{ overflow: "visible" }}>
            <circle cx="44" cy="44" r={r} fill="none" stroke="var(--track)" strokeWidth="8" />
            {frac > 0 && Array.from({ length: segments }, (_, i) => {
              const segFrac = frac / segments;
              const mid = (i + 0.5) * segFrac;
              return (
                <circle key={i} cx="44" cy="44" r={r} fill="none" stroke={ringColor(mid)} strokeWidth="8"
                  strokeDasharray={`${segFrac * c + 0.6} ${c}`}
                  strokeDashoffset={-i * segFrac * c}
                  transform="rotate(-90 44 44)" />
              );
            })}
            {frac > 0 && frac < 1 && <circle cx="44" cy={44 - r} r="4" fill={ringColor(0)} />}
            {/* pointer dot at the percentage position, with a soft halo */}
            <circle cx={dotX} cy={dotY} r="9" fill={endColor} opacity="0.22" />
            <circle cx={dotX} cy={dotY} r="4.5" fill="#ffffff"
              style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.25))" }} />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center text-[21px] font-medium tabular-nums">{trim(remaining)}<span className="text-[13px] font-medium text-[var(--dim2)]">%</span></div>
        </div>
        <div className="min-w-0">
          <p className="text-sm text-[var(--dim2)]">{snap.hasSubscription ? t.subRemaining : t.freeRemaining}</p>
          <p className="mt-1 text-[15px] font-medium" style={{ color: statusColor }}>{remaining === 0 ? t.usedUp : low ? t.almostOut : t.plenty}</p>
          <p className="mt-1 text-sm leading-relaxed tabular-nums text-[var(--sub)]">
            {t.resetAt(reset.toLocaleString(localeOf(lang), { weekday: "short", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" }))}
            <br />{countdown}
          </p>
        </div>
      </div>
      <div className="mt-3">
        <Row label={t.used} value={`${trim(snap.weeklyUsedPct)}%`} />
        <Row label={t.remaining} value={`${trim(remaining)}%`} strong />
        <Row label={t.subStatus} value={snap.hasSubscription ? t.subOn : t.subOff} />
        {snap.plans.length > 0 && (
          <Row label={t.plans} value={snap.plans.map((p) => `${p.name} ${p.price.replace(/\.00(?=\s|$)/g, "").replace(/per month/i, lang === "en" ? "/mo" : "/月").replace(/\s+\/(月|mo)/g, "/$1")}`).join(" · ")} />
        )}
      </div>
    </Card>
  );
}

function prevOf(history: HistoryPoint[]): HistoryPoint | undefined {
  return history.length >= 2 ? history[history.length - 2] : undefined;
}
function baselineOf(history: HistoryPoint[], now: number): { point: HistoryPoint; kind: "24h" | "first" } | undefined {
  if (history.length < 2) return undefined;
  const cutoff = now - 24 * 3600 * 1000;
  const dayAgo = [...history].reverse().find((hh) => new Date(hh.syncedAt).getTime() <= cutoff);
  if (dayAgo) return { point: dayAgo, kind: "24h" };
  const first = history[0];
  return first ? { point: first, kind: "first" } : undefined;
}

function ExtraCard({ snap, history, cardStyle, t, lang }: { snap: Snapshot; history: HistoryPoint[]; cardStyle: React.CSSProperties; t: Str; lang: Lang }) {
  const prev = prevOf(history);
  const delta = prev ? snap.extraRemainingTokens - prev.extraRemainingTokens : 0;
  return (
    <Card cardStyle={cardStyle} title={t.extraTitle}
      right={<span className="text-sm font-medium tabular-nums" style={{ color: snap.extraUsedPct >= 90 ? "#ff3b30" : "#248a3d" }}>{t.usedPct(trim(snap.extraUsedPct))}</span>}>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <p className="text-[26px] font-medium leading-tight tabular-nums">{fmtTokens(snap.extraRemainingTokens, lang)}</p>
        <p className="text-[15px] text-[var(--sub)]">{t.tokenRemaining}</p>
      </div>
      {/* Remaining-proportion fill, color follows usage green→yellow→red
          (same scale as the weekly ring): 0% used is a full green bar,
          the used-up part stays light gray. */}
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--track)]" role="img" aria-label={t.extraBarAria(snap.extraUsedPct)}>
        <div className="h-full rounded-full transition-[width] duration-500"
          style={{
            width: `${Math.max(0, 100 - Math.min(100, snap.extraUsedPct))}%`,
            background: ringColor(Math.max(0, 100 - snap.extraUsedPct) / 100),
          }} />
      </div>
      <div className="mt-3">
        <Row label={t.exactRemaining} value={`${snap.extraRemainingTokens.toLocaleString(localeOf(lang))} token`} />
        <Row label={t.usedRatio} value={`${trim(snap.extraUsedPct)}%`} />
        {prev && <Row label={t.vsLastSync(fmtTime(prev.syncedAt, lang))} value={signed(`${fmtTokens(Math.abs(delta), lang)} token`, delta, lang)} />}
      </div>
    </Card>
  );
}

function DeltaCard({ history, cardStyle, now, t, lang }: { history: HistoryPoint[]; cardStyle: React.CSSProperties; now: number; t: Str; lang: Lang }) {
  const latest = history[history.length - 1];
  const prev = prevOf(history);
  const base = baselineOf(history, now);
  const rows: { label: string; vsPrev: string; vsBase: string }[] = [];
  if (latest && prev && base) {
    const mk = (label: string, get: (hh: HistoryPoint) => number, fmt: (abs: number) => string) => {
      const dPrev = get(latest) - get(prev);
      const dBase = get(latest) - get(base.point);
      rows.push({ label, vsPrev: signed(fmt(Math.abs(dPrev)), dPrev, lang), vsBase: signed(fmt(Math.abs(dBase)), dBase, lang) });
    };
    mk(t.rowCloud, (hh) => hh.cloudUsedGb * 1024, (v) => fmtMb(v));
    mk(t.rowExtra, (hh) => hh.extraRemainingTokens, (v) => `${fmtTokens(v, lang)} token`);
    mk(t.rowWeekly, (hh) => hh.weeklyUsedPct, (v) => t.pp(trim(v)));
    mk(t.rowImages, (hh) => hh.imageFiles, (v) => t.files(Math.round(v)));
    mk(t.rowVideos, (hh) => hh.videoFiles, (v) => t.files(Math.round(v)));
    mk(t.rowMedia, (hh) => hh.mediaMb, (v) => fmtMb(v));
  }
  return (
    <Card cardStyle={cardStyle} title={t.deltaTitle}>
      {!latest || !prev || !base ? (
        <p className="text-[15px] leading-relaxed text-[var(--sub)]">{t.deltaOnlyOne}</p>
      ) : (
        <>
          <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-2 text-[15px]">
            <span className="text-sm text-[var(--dim2)]">{t.item}</span>
            <span className="text-right text-sm text-[var(--dim2)]">{t.vsPrev}<br />{fmtTime(prev.syncedAt, lang)}</span>
            <span className="text-right text-sm text-[var(--dim2)]">{base.kind === "24h" ? t.near24h : t.sinceFirst(fmtDateTime(base.point.syncedAt, lang))}</span>
            {rows.map((row) => (
              <div key={row.label} className="contents">
                <span className="border-t border-[var(--line)] pt-2 text-[var(--sub)]">{row.label}</span>
                <span className="border-t border-[var(--line)] pt-2 text-right tabular-nums">{row.vsPrev}</span>
                <span className="border-t border-[var(--line)] pt-2 text-right tabular-nums">{row.vsBase}</span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm leading-relaxed text-[var(--dim2)]">{t.deltaNote}</p>
        </>
      )}
    </Card>
  );
}

/* One iOS system color per metric (light / dark): the bars and the
   selected tab capsule share it, so each metric has its own color. */
const METRICS = [
  { key: "cloud", labelKey: "metricCloud", color: ["#007aff", "#0a84ff"], get: (hh: HistoryPoint) => hh.cloudUsedGb, fmt: (v: number) => `${trim2(v)} GiB` },
  { key: "weekly", labelKey: "metricWeekly", color: ["#ff9500", "#ff9f0a"], get: (hh: HistoryPoint) => hh.weeklyUsedPct, fmt: (v: number) => `${trim(v)}%` },
  { key: "extra", labelKey: "metricExtra", color: ["#af52de", "#bf5af2"], get: (hh: HistoryPoint) => hh.extraRemainingTokens / 1e8, fmt: (v: number, lang: Lang) => (lang === "en" ? `${trim2(v / 10)}B` : `${trim2(v)} 亿`) },
  { key: "media", labelKey: "metricMedia", color: ["#34c759", "#30d158"], get: (hh: HistoryPoint) => hh.imageFiles + hh.videoFiles, fmt: (v: number, lang: Lang) => STR[lang].files(Math.round(v)) },
] as const;

function HistoryCard({ history, cardStyle, sound, t, lang, dark }: { history: HistoryPoint[]; cardStyle: React.CSSProperties; sound: boolean; t: Str; lang: Lang; dark: boolean }) {
  const [metricKey, setMetricKey] = useState<(typeof METRICS)[number]["key"]>("cloud");
  const [sel, setSel] = useState<number | null>(null);
  const metric = METRICS.find((m) => m.key === metricKey) ?? METRICS[0];
  const metricLabel = t[metric.labelKey];
  const colorOf = (m: (typeof METRICS)[number]) => (dark ? m.color[1] : m.color[0]);
  const points = history.slice(-24);
  const values = points.map(metric.get);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 0;
  const avg = values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;
  const selIdx = Math.min(sel ?? points.length - 1, points.length - 1);
  const selPoint = points[selIdx];
  const selPrev = selIdx > 0 ? points[selIdx - 1] : undefined;
  const labelEvery = Math.max(1, Math.ceil(points.length / 6));
  return (
    <Card cardStyle={cardStyle} title={t.historyTitle}>
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t.metricGroupAria}>
        {METRICS.map((m) => {
          const active = metricKey === m.key;
          return (
            <button key={m.key} type="button" aria-label={t[m.labelKey]} aria-pressed={active}
              onClick={() => { blip(sound); setMetricKey(m.key); setSel(null); }}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm ${active ? "font-medium text-white" : "bg-[var(--chip)] text-[var(--sub)]"}`}
              style={active ? { background: colorOf(m) } : undefined}>
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full"
                style={{
                  background: active ? "#ffffff" : colorOf(m),
                  opacity: active ? 0.9 : 1,
                }} />
              {t[m.labelKey]}
            </button>
          );
        })}
      </div>
      {points.length < 2 || !selPoint ? (
        <p className="text-[15px] leading-relaxed text-[var(--sub)]">{t.historyTooFew}</p>
      ) : (
        <>
          <div className="flex h-36 items-end gap-[3px]" role="group" aria-label={t.chartAria(metricLabel)}>
            {points.map((p, i) => {
              const v = metric.get(p);
              const heightPct = max === min ? 45 : 12 + (88 * (v - min)) / (max - min);
              return (
                <button key={p.syncedAt} type="button"
                  aria-label={`${fmtDateTime(p.syncedAt, lang)} ${metricLabel} ${metric.fmt(v, lang)}`}
                  aria-pressed={i === selIdx}
                  onClick={() => { blip(sound); setSel(i); }}
                  className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
                  <span className="w-full max-w-9 rounded-t-[4px]"
                    style={{ height: `${heightPct}%`, background: colorOf(metric), opacity: i === selIdx ? 1 : 0.42 }} />
                  <span className={`h-4 text-[10px] tabular-nums ${i === selIdx ? "font-semibold" : "text-[var(--dim2)]"}`}>
                    {i % labelEvery === 0 || i === points.length - 1 ? fmtTime(p.syncedAt, lang) : ""}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[15px] leading-relaxed">
            <span className="font-medium tabular-nums">{fmtDateTime(selPoint.syncedAt, lang, true)}</span> · {metricLabel}{" "}
            <span className="font-medium tabular-nums">{metric.fmt(metric.get(selPoint), lang)}</span>
            {selPrev && <> · {t.vsPrevPoint} {signed(metric.fmt(Math.abs(metric.get(selPoint) - metric.get(selPrev)), lang), metric.get(selPoint) - metric.get(selPrev), lang)}</>}
          </p>
          <div className="mt-2 grid grid-cols-4 gap-2 text-center text-sm">
            {([[t.latest, values[values.length - 1] ?? 0], [t.min, min], [t.max, max], [t.avg, avg]] as const).map(([label, v]) => (
              <div key={label} className="rounded-xl bg-[var(--chip)] px-1 py-2">
                <p className="text-[var(--dim2)]">{label}</p>
                <p className="mt-0.5 font-medium tabular-nums">{metric.fmt(v, lang)}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm leading-relaxed text-[var(--dim2)]">
            {t.historyNote(points.length, fmtDateTime(points[0]?.syncedAt ?? selPoint.syncedAt, lang), fmtDateTime(points[points.length - 1]?.syncedAt ?? selPoint.syncedAt, lang))}
          </p>
        </>
      )}
    </Card>
  );
}

function CloudCard({ snap, history, cardStyle, t, lang, dark }: { snap: Snapshot; history: HistoryPoint[]; cardStyle: React.CSSProperties; t: Str; lang: Lang; dark: boolean }) {
  const remaining = Math.max(0, snap.cloudTotalGb - snap.cloudUsedGb);
  const pct = snap.cloudTotalGb > 0 ? (snap.cloudUsedGb / snap.cloudTotalGb) * 100 : 0;
  const sorted = [...snap.cloudBreakdown].sort((a, b) => b.mb - a.mb);
  const usedMb = snap.cloudUsedGb * 1024;
  const prev = prevOf(history);
  const deltaMb = prev ? (snap.cloudUsedGb - prev.cloudUsedGb) * 1024 : 0;
  let spare = 0;
  const colors = sorted.map((b) => cloudColor(b.label, CLOUD_LABEL_COLORS[b.label] ? 0 : spare++, dark));
  return (
    <Card cardStyle={cardStyle} title={t.cloudTitle}>
      <p className="text-[15px] text-[var(--sub)]">{t.cloudRemaining} <span className="text-[24px] font-medium tabular-nums text-[var(--ink)]">{trim2(remaining)} <span className="text-[15px] font-medium">GiB</span></span></p>
      <p className="text-sm tabular-nums text-[var(--dim2)]">
        {t.cloudUsedOf(trim2(snap.cloudUsedGb), trim2(snap.cloudTotalGb), trim(pct))}
        {prev && <> · {t.vsLast} {signed(fmtMb(Math.abs(deltaMb)), deltaMb, lang)}</>}
      </p>
      {/* Segmented bar: each segment's width is that category's share of
          used space (same % as the list below) and its color matches the
          square next to the category. */}
      <div className="mt-3 flex h-3 gap-[2px] overflow-hidden rounded-full bg-[var(--track)]" role="img" aria-label={t.cloudAria(trim(pct))}>
        {sorted.map((b, i) => (
          <div key={b.label} className="h-full min-w-0"
            style={{ width: usedMb > 0 ? `${(b.mb / usedMb) * 100}%` : 0, background: colors[i] }} />
        ))}
      </div>
      <ul className="mt-3 flex flex-col gap-2 text-[15px]">
        {sorted.map((b, i) => (
          <li key={b.label} className="flex items-center gap-2">
            <span className="h-3.5 w-3.5 shrink-0 rounded-[5px]" style={{ background: colors[i] }} />
            <span className="min-w-0 truncate text-[var(--sub)]">{b.label}</span>
            <span className="ml-auto shrink-0 tabular-nums text-[var(--dim2)]">{usedMb > 0 ? `${trim((b.mb / usedMb) * 100)}%` : "—"}</span>
            <span className="w-24 shrink-0 text-right tabular-nums">{fmtMb(b.mb)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-[var(--dim2)]">{t.cloudNote}</p>
    </Card>
  );
}

function MediaCard({ snap, history, cardStyle, t, lang }: { snap: Snapshot; history: HistoryPoint[]; cardStyle: React.CSSProperties; t: Str; lang: Lang }) {
  const total = snap.imageFiles + snap.videoFiles;
  const prev = prevOf(history);
  return (
    <Card cardStyle={cardStyle} title={t.mediaTitle}>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl bg-[var(--chip)] p-4">
          <p className="text-sm text-[var(--dim2)]">{t.images}</p>
          <p className="mt-1 text-[20px] font-medium tabular-nums">{snap.imageFiles} <span className="text-sm font-medium">{lang === "zh" ? "个" : ""}</span></p>
          {prev && <p className="mt-1 text-sm tabular-nums text-[var(--dim2)]">{t.vsLast} {signed(t.files(Math.abs(snap.imageFiles - prev.imageFiles)), snap.imageFiles - prev.imageFiles, lang)}</p>}
        </div>
        <div className="rounded-xl bg-[var(--chip)] p-4">
          <p className="text-sm text-[var(--dim2)]">{t.videos}</p>
          <p className="mt-1 text-[20px] font-medium tabular-nums">{snap.videoFiles} <span className="text-sm font-medium">{lang === "zh" ? "个" : ""}</span></p>
          {prev && <p className="mt-1 text-sm tabular-nums text-[var(--dim2)]">{t.vsLast} {signed(t.files(Math.abs(snap.videoFiles - prev.videoFiles)), snap.videoFiles - prev.videoFiles, lang)}</p>}
        </div>
      </div>
      <div className="mt-3">
        <Row label={t.totalFiles} value={t.files(total)} strong />
        <Row label={t.mediaSize} value={fmtMb(snap.mediaMb)} />
        {total > 0 && <Row label={t.avgPerFile} value={fmtMb(snap.mediaMb / total)} />}
      </div>
      <p className="mt-2 text-sm leading-relaxed text-[var(--dim2)]">{t.mediaNote}</p>
    </Card>
  );
}

function Segmented<T extends string>({ value, options, onChange, ariaLabel, accent, accentText }: {
  value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; ariaLabel: string; accent: string; accentText: string;
}) {
  return (
    <div className="flex rounded-full bg-[var(--chip)] p-1" role="group" aria-label={ariaLabel}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-label={o.label} aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`min-h-0 rounded-full px-3.5 py-1.5 text-sm ${value === o.value ? "font-medium" : "text-[var(--sub)]"}`}
          style={value === o.value ? { background: accent, color: accentText } : undefined}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function SettingsCard({ cardStyle, t, lang, setLang, sound, setSound, accent, accentText, modePref, setModePref, dark }: {
  cardStyle: React.CSSProperties; t: Str; lang: Lang; setLang: (l: Lang) => void;
  sound: boolean; setSound: (b: boolean) => void;
  accent: string; accentText: string;
  modePref: ModePref; setModePref: (m: ModePref) => void; dark: boolean;
}) {
  return (
    <Card cardStyle={cardStyle} title={t.settingsTitle}>
      <div className="flex items-center justify-between gap-3 text-[15px]">
        <span>{t.appearance}</span>
        <Segmented value={modePref} ariaLabel={t.appearance} accent={accent} accentText={accentText}
          options={[{ value: "auto", label: t.auto }, { value: "light", label: t.light }, { value: "dark", label: t.dark }]}
          onChange={(m) => { blip(sound); setModePref(m); }} />
      </div>
      {modePref === "auto" && <p className="mt-1 text-right text-sm text-[var(--dim2)]">{t.autoNow(dark)}</p>}

      <div className="mt-4 flex items-center justify-between gap-3 text-[15px]">
        <span>{t.language}</span>
        <Segmented value={lang} ariaLabel={t.language} accent={accent} accentText={accentText}
          options={[{ value: "zh", label: "中文" }, { value: "en", label: "English" }]}
          onChange={(l) => { blip(sound); setLang(l); }} />
      </div>

      <div className="mt-4 flex items-center justify-between text-[15px]">
        <span>{t.sound}</span>
        <button type="button" role="switch" aria-checked={sound} aria-label={t.sound}
          onClick={() => { setSound(!sound); blip(!sound); }}
          className="h-8 w-14 rounded-full p-1"
          style={{ background: sound ? "#34c759" : "var(--track)" }}>
          <span className={`block h-6 w-6 rounded-full bg-white transition-transform ${sound ? "translate-x-6" : ""}`} />
        </button>
      </div>
    </Card>
  );
}

function Footer({ snap, snapshotCount, t }: { snap: Snapshot; snapshotCount: number; t: Str }) {
  return (
    <footer className="px-1 pt-1 text-sm leading-relaxed text-[var(--dim2)]">
      <p>{t.footer1(snapshotCount)}</p>
      <p className="mt-2">{t.footer2(snap.hasSubscription)}</p>
    </footer>
  );
}
