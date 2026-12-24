import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type Usage = ApiResponse<typeof api, "getUsage">;
type Snapshot = NonNullable<Usage["snapshot"]>;
type HistoryPoint = Usage["history"][number];
type Lang = "zh" | "en";
type ModePref = "auto" | "light" | "dark";

const CLOUD_COLORS = ["#ff9500", "#32ade6", "#af52de", "#34c759", "#ff3b30", "#8e8e93", "#5ac8fa", "#ffcc00", "#aeaeb2"];
const SYNC_TIMEOUT_MS = 6 * 60 * 1000;

const PRESETS: { hex: string; zh: string; en: string }[] = [
  { hex: "#007aff", zh: "蓝色", en: "Blue" },
  { hex: "#ff9500", zh: "橙色", en: "Orange" },
  { hex: "#af52de", zh: "紫色", en: "Purple" },
  { hex: "#34c759", zh: "绿色", en: "Green" },
  { hex: "#ff2d55", zh: "粉红", en: "Pink" },
  { hex: "#32ade6", zh: "天蓝", en: "Sky" },
  { hex: "#5856d6", zh: "靛蓝", en: "Indigo" },
  { hex: "#ff3b30", zh: "红色", en: "Red" },
  { hex: "#00c7be", zh: "薄荷", en: "Mint" },
  { hex: "#bf8f00", zh: "金色", en: "Gold" },
];

/* ---------- color helpers ---------- */
function normalizeHex(raw: string): string | null {
  const s = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(s)) return `#${s.split("").map((c) => c + c).join("").toLowerCase()}`;
  return null;
}
function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: l * 100 };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { h, s: s * 100, l: l * 100 };
}
function hslToHex(h: number, s: number, l: number): string {
  const sn = s / 100, ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  const seg = Math.floor(h / 60) % 6;
  const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][seg] ?? [0, 0, 0];
  return `#${rgb.map((v) => Math.round((v + m) * 255).toString(16).padStart(2, "0")).join("")}`;
}
/** Clamp lightness so a too-pale / too-deep pick stays readable in both modes. */
function calibrateAccent(hex: string, dark: boolean): string {
  const { h, s, l } = hexToHsl(hex);
  const sat = Math.max(s, 45);
  const light = dark ? Math.min(72, Math.max(48, l)) : Math.min(58, Math.max(30, l));
  return hslToHex(h, sat, light);
}

/* ---------- local prefs (this device only) ---------- */
function loadPref<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const v = localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch { return fallback; }
}
function loadHex(): string {
  try { return normalizeHex(localStorage.getItem("usage-theme-color") ?? "") ?? "#007aff"; }
  catch { return "#007aff"; }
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
function relAgo(iso: string, now: number, lang: Lang): string {
  const sec = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (lang === "en") {
    if (sec < 60) return `${sec}s ago`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `${trim(sec / 3600)}h ago`;
    return `${trim(sec / 86400)}d ago`;
  }
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (sec < 86400) return `${trim(sec / 3600)} 小时前`;
  return `${trim(sec / 86400)} 天前`;
}

/* ---------- strings ---------- */
const zh = {
  lastSync: "上次同步",
  snapshots: (n: number) => `共 ${n} 条快照`,
  notSynced: "尚未同步",
  sync: "↻ 同步",
  syncing: (s: number) => `同步中 ${s}s`,
  syncAria: "立即同步",
  langAria: "语言 / Language",
  loading: "加载中…",
  loadFail: "加载失败，请点同步重试。",
  noData: "暂无数据",
  noDataBody: "首次同步正在进行，新快照落地后这里会显示真实用量。",
  waitingAuto: "数据已超过 15 分钟，正在自动同步，新数据落地后自动更新…",
  waitingManual: "正在同步，等待新数据落地…",
  waitingStarted: "同步任务已启动，正在实测订阅额度与磁盘占用，新数据落地后这里自动更新…",
  waited: (s: number) => `（已等待 ${s} 秒）`,
  syncDone: (d: string) => `同步完成 · ${d}`,
  syncSameValues: "数值与上次相同，同步时间已更新",
  startFailSuffix: "下方仍是上次同步的数据。",
  startError: "同步启动失败，下方仍是上次同步的数据，请稍后点「同步」重试。",
  timeout: (d: string | null) => `同步超时：6 分钟内没等到新快照，下方仍是${d ? ` ${d}` : "旧"}的数据。点「同步」可重试，每小时自动同步也会继续。`,
  deltaCloud: "云空间",
  deltaExtra: "额外额度",
  deltaImages: "图片文件",
  deltaVideos: "视频文件",
  files: (n: number) => `${n} 个`,
  weeklyTitle: "本周剩余用量",
  usedUp: "本周已用完",
  almostOut: "快用完了",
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
  deltaNote: "变化由真实快照相减得出；每小时自动同步一条，手动同步也会加一条。",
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
  settingsTitle: "外观与液态玻璃",
  themeColor: "主题颜色",
  customColor: "自选",
  hexAria: "主题色值（#RRGGBB）",
  pickerAria: "取色器",
  calibrated: "已自动校准明暗，保证可读",
  appearance: "明亮 / 暗黑",
  auto: "自动",
  light: "浅色",
  dark: "深色",
  autoNow: (isDark: boolean) => `跟随系统 · 当前${isDark ? "深色" : "浅色"}`,
  language: "语言",
  opacity: "透明度",
  blur: "模糊",
  sound: "轻音效",
  footer1: (n: number) => `数据口径：周额度、额外额度与档位价来自订阅状态实测；云空间与生成媒体来自磁盘实测；变化与趋势由 ${n} 条真实同步快照相减得出。无独立 token 明细台账，今日用量与对话/Space 分类拆分无法提供，不用示例数填充。`,
  footer2: (sub: boolean) => `刷新方式：打开时数据超过 15 分钟自动同步，每小时静默同步一次，页面开着每分钟自动拉取新快照；手动同步会一直等到新快照落地才报完成，6 分钟未落地会明确报超时。当前${sub ? "已开通订阅" : "未开通订阅，用免费周额度"}，额外额度单独计。外观、主题色与语言只存本机。`,
};
type Str = typeof zh;
const en: Str = {
  lastSync: "Last synced",
  snapshots: (n) => `${n} snapshots`,
  notSynced: "Not synced yet",
  sync: "↻ Sync",
  syncing: (s) => `Syncing ${s}s`,
  syncAria: "Sync now",
  langAria: "Language / 语言",
  loading: "Loading…",
  loadFail: "Failed to load. Tap Sync to retry.",
  noData: "No data yet",
  noDataBody: "The first sync is running; real usage will appear once the snapshot lands.",
  waitingAuto: "Data is over 15 minutes old; auto-syncing, this page updates when the new snapshot lands…",
  waitingManual: "Syncing, waiting for the new snapshot…",
  waitingStarted: "Sync started; measuring subscription quota and disk usage, this page updates when the new snapshot lands…",
  waited: (s) => ` (waited ${s}s)`,
  syncDone: (d) => `Sync complete · ${d}`,
  syncSameValues: "Values unchanged; sync time updated",
  startFailSuffix: "Showing the last synced data below.",
  startError: "Could not start sync. Showing the last synced data below; tap Sync to retry.",
  timeout: (d) => `Sync timed out: no new snapshot within 6 minutes. Below is still ${d ? `the ${d}` : "the old"} data. Tap Sync to retry; the hourly auto-sync keeps running.`,
  deltaCloud: "Cloud storage",
  deltaExtra: "Extra credit",
  deltaImages: "Image files",
  deltaVideos: "Video files",
  files: (n) => `${n}`,
  weeklyTitle: "Weekly quota remaining",
  usedUp: "Used up this week",
  almostOut: "Almost out",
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
  deltaNote: "Changes are differences between real snapshots; one is added every hour and on each manual sync.",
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
  settingsTitle: "Appearance & glass",
  themeColor: "Theme color",
  customColor: "Custom",
  hexAria: "Theme color value (#RRGGBB)",
  pickerAria: "Color picker",
  calibrated: "Lightness auto-adjusted for readability",
  appearance: "Light / dark",
  auto: "Auto",
  light: "Light",
  dark: "Dark",
  autoNow: (isDark) => `Follows system · currently ${isDark ? "dark" : "light"}`,
  language: "Language",
  opacity: "Opacity",
  blur: "Blur",
  sound: "Soft sound",
  footer1: (n) => `How to read this: weekly quota, extra credit and plan prices come from measured subscription status; cloud storage and generated media from measured disk usage; changes and trends are differences across ${n} real sync snapshots. There is no separate token ledger, so today's usage and chat/Space splits can't be provided and are never filled with sample numbers.`,
  footer2: (sub) => `Refreshing: opening the page auto-syncs when data is over 15 minutes old, a silent sync runs hourly, and an open page pulls new snapshots every minute; a manual sync only reports done once a new snapshot lands, and reports a timeout after 6 minutes. Currently ${sub ? "subscribed" : "not subscribed, on the free weekly quota"}; extra credit is counted separately. Appearance, theme color and language are stored on this device only.`,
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
type SyncState =
  | { kind: "idle" }
  | { kind: "waiting"; code: "auto" | "manual" | "started" }
  | { kind: "success"; at: string; deltas: SyncDeltas | null }
  | { kind: "error"; code: "startFail" | "startError" | "timeout"; serverMsg?: string; at?: string | null };

function syncText(sync: Exclude<SyncState, { kind: "idle" }>, t: Str, lang: Lang): string {
  if (sync.kind === "waiting") {
    return sync.code === "auto" ? t.waitingAuto : sync.code === "started" ? t.waitingStarted : t.waitingManual;
  }
  if (sync.kind === "error") {
    if (sync.code === "startFail") return `${sync.serverMsg ?? ""}${t.startFailSuffix}`;
    if (sync.code === "startError") return t.startError;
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

export function App() {
  const [opacity, setOpacity] = useState(50);
  const [blur, setBlur] = useState(14);
  const [sound, setSound] = useState(true);
  const [sync, setSync] = useState<SyncState>({ kind: "idle" });
  const [now, setNow] = useState(() => Date.now());
  const [lang, setLang] = useState<Lang>(() => loadPref("usage-lang", "zh", ["zh", "en"] as const));
  const [modePref, setModePref] = useState<ModePref>(() => loadPref("usage-appearance", "auto", ["auto", "light", "dark"] as const));
  const [themeHex, setThemeHex] = useState<string>(() => loadHex());
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const autoRefreshed = useRef(false);
  const syncBase = useRef<{ syncedAt: string | null; count: number; startedAt: number } | null>(null);
  const waiting = sync.kind === "waiting";
  const t = STR[lang];
  const dark = modePref === "auto" ? systemDark : modePref === "dark";
  const accent = calibrateAccent(themeHex, dark);
  const accentHsl = hexToHsl(accent);
  const accentText = accentHsl.l > 55 ? "#1c1c1e" : "#ffffff";

  useEffect(() => { savePref("usage-lang", lang); }, [lang]);
  useEffect(() => { savePref("usage-appearance", modePref); }, [modePref]);
  useEffect(() => { savePref("usage-theme-color", themeHex); }, [themeHex]);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // While a sync is in flight, poll every 4s until the new snapshot lands;
  // otherwise refresh once a minute so the hourly cron shows up on its own.
  const usage = useQuery({
    queryKey: ["usage"],
    queryFn: () => api.getUsage({}),
    refetchInterval: waiting ? 4000 : 60000,
    refetchOnWindowFocus: true,
  });
  const snap = usage.data?.snapshot ?? null;
  const history = useMemo(() => usage.data?.history ?? [], [usage.data]);
  const snapshotCount = usage.data?.snapshotCount ?? 0;

  const refresh = useMutation({
    mutationFn: () => api.refreshUsage({}),
    onSuccess: (r) => {
      if (!r.started) {
        setSync({ kind: "error", code: "startFail", serverMsg: r.message });
      } else {
        setSync((prev) => prev.kind === "waiting" ? { kind: "waiting", code: "started" } : prev);
      }
    },
    onError: () => setSync({ kind: "error", code: "startError" }),
  });

  function startSync(auto: boolean) {
    if (waiting || refresh.isPending) return;
    syncBase.current = { syncedAt: snap?.syncedAt ?? null, count: snapshotCount, startedAt: Date.now() };
    setSync({ kind: "waiting", code: auto ? "auto" : "manual" });
    refresh.mutate();
  }

  // Tick for the countdown / relative time; every second while waiting so
  // the elapsed counter and timeout stay honest.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), waiting ? 1000 : 30000);
    return () => clearInterval(timer);
  }, [waiting]);

  // Open-time auto sync when the snapshot is stale or missing.
  useEffect(() => {
    if (autoRefreshed.current || usage.isPending || usage.error) return;
    const stale = !snap || Date.now() - new Date(snap.syncedAt).getTime() > 15 * 60 * 1000;
    if (stale) {
      autoRefreshed.current = true;
      startSync(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usage.isPending, usage.error, snap?.syncedAt]);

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

  // Never pretend: if no new snapshot lands in 6 minutes, say so.
  useEffect(() => {
    if (!waiting || !syncBase.current) return;
    if (now - syncBase.current.startedAt > SYNC_TIMEOUT_MS) {
      setSync({ kind: "error", code: "timeout", at: snap?.syncedAt ?? null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, waiting]);

  const glass: React.CSSProperties = {
    background: dark
      ? `rgba(26,26,32,${Math.max(opacity, 55) / 100})`
      : `rgba(255,255,255,${opacity / 100})`,
    backdropFilter: `blur(${blur}px) saturate(160%)`,
    WebkitBackdropFilter: `blur(${blur}px) saturate(160%)`,
  };
  const elapsedSec = waiting && syncBase.current ? Math.floor((now - syncBase.current.startedAt) / 1000) : 0;
  const h = accentHsl.h;
  const pageBg = dark
    ? `linear-gradient(160deg, hsl(${h} 45% 16%) 0%, #0a0a0f 45%, hsl(${(h + 50) % 360} 40% 13%) 100%)`
    : `linear-gradient(160deg, hsl(${h} 85% 83%) 0%, hsl(${(h + 40) % 360} 80% 90%) 35%, hsl(${(h + 300) % 360} 70% 89%) 68%, hsl(${(h + 30) % 360} 85% 88%) 100%)`;
  const vars = {
    "--ink": dark ? "#f5f5f7" : "#1c1c1e",
    "--sub": dark ? "#d1d1d6" : "#3a3a3c",
    "--dim2": dark ? "#aeaeb2" : "#6e6e73",
    "--chip": dark ? "rgba(255,255,255,.09)" : "rgba(255,255,255,.4)",
    "--chip-strong": dark ? "rgba(255,255,255,.18)" : "#ffffff",
    "--ring": dark ? "rgba(255,255,255,.14)" : "rgba(255,255,255,.6)",
    "--line": dark ? "rgba(255,255,255,.12)" : "rgba(255,255,255,.5)",
    "--track": dark ? "rgba(255,255,255,.16)" : "rgba(120,130,150,.25)",
    "--accent": accent,
    colorScheme: dark ? "dark" : "light",
  } as React.CSSProperties;

  return (
    <div className="min-h-screen text-[var(--ink)] transition-[background] duration-500" style={{ ...vars, background: pageBg }}>
      <SafeAreaTopScrim backgroundColor="transparent" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-10 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3">
          <p className="min-w-0 flex-1 basis-44 text-sm leading-snug text-[var(--sub)]">
            {snap
              ? <>{t.lastSync} <strong className="tabular-nums">{fmtDateTime(snap.syncedAt, lang, true)}</strong> · {relAgo(snap.syncedAt, now, lang)} · {t.snapshots(snapshotCount)}</>
              : t.notSynced}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex rounded-full p-1 shadow-sm ring-1 ring-[var(--ring)]" style={glass} role="group" aria-label={t.langAria}>
              {(["zh", "en"] as const).map((l) => (
                <button key={l} type="button" aria-label={l === "zh" ? "中文" : "English"} aria-pressed={lang === l}
                  onClick={() => { blip(sound); setLang(l); }}
                  className={`min-h-0 rounded-full px-3 py-1 text-sm transition active:scale-95 ${lang === l ? "font-semibold shadow" : "text-[var(--sub)]"}`}
                  style={lang === l ? { background: accent, color: accentText } : undefined}>
                  {l === "zh" ? "中" : "EN"}
                </button>
              ))}
            </div>
            <button
              type="button"
              aria-label={t.syncAria}
              disabled={waiting}
              onClick={() => { blip(sound); startSync(false); }}
              className="shrink-0 rounded-full px-4 py-2 text-sm font-medium tabular-nums shadow-sm ring-1 ring-[var(--ring)] transition active:scale-95 disabled:opacity-60"
              style={glass}
            >
              {waiting ? t.syncing(elapsedSec) : t.sync}
            </button>
          </div>
        </div>

        {sync.kind !== "idle" && (
          <p
            role={sync.kind === "error" ? "alert" : "status"}
            className="mb-4 rounded-2xl px-4 py-3 text-sm leading-relaxed shadow-sm ring-1 ring-[var(--ring)]"
            style={{
              ...glass,
              background: sync.kind === "success"
                ? (dark ? "rgba(20,70,38,.72)" : "rgba(209,245,220,.75)")
                : sync.kind === "error"
                  ? (dark ? "rgba(90,26,22,.75)" : "rgba(255,220,218,.8)")
                  : glass.background,
              color: sync.kind === "error" ? (dark ? "#ffb4ab" : "#8c1d18") : "var(--ink)",
            }}
          >
            {sync.kind === "waiting" ? `⏳ ${syncText(sync, t, lang)}${t.waited(elapsedSec)}` : sync.kind === "success" ? `✅ ${syncText(sync, t, lang)}` : `⚠️ ${syncText(sync, t, lang)}`}
          </p>
        )}

        {usage.isPending && <p className="py-16 text-center text-[var(--sub)]">{t.loading}</p>}
        {usage.error && <p className="py-16 text-center text-[#ff453a]">{t.loadFail}</p>}
        {!usage.isPending && !snap && (
          <section className="rounded-[28px] p-6 shadow-lg ring-1 ring-[var(--ring)]" style={glass}>
            <h2 className="text-lg font-semibold">{t.noData}</h2>
            <p className="mt-2 text-sm text-[var(--sub)]">{t.noDataBody}</p>
          </section>
        )}

        {snap && (
          <div className="flex flex-col gap-4">
            <WeeklyCard snap={snap} glass={glass} now={now} t={t} lang={lang} accent={accent} />
            <ExtraCard snap={snap} history={history} glass={glass} t={t} lang={lang} accent={accent} />
            <DeltaCard history={history} glass={glass} now={now} t={t} lang={lang} />
            <HistoryCard history={history} glass={glass} sound={sound} t={t} lang={lang} accent={accent} />
            <CloudCard snap={snap} history={history} glass={glass} t={t} lang={lang} accent={accent} />
            <MediaCard snap={snap} history={history} glass={glass} t={t} lang={lang} />
            <SettingsCard
              glass={glass} t={t} lang={lang} setLang={setLang}
              opacity={opacity} setOpacity={setOpacity} blur={blur} setBlur={setBlur}
              sound={sound} setSound={setSound}
              themeHex={themeHex} setThemeHex={setThemeHex} accent={accent} accentText={accentText}
              modePref={modePref} setModePref={setModePref} dark={dark}
            />
            <Footer snap={snap} snapshotCount={snapshotCount} t={t} />
          </div>
        )}
      </main>
      <style>{`@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}} .rise{animation:rise .55s cubic-bezier(.22,1,.36,1) both} @media (prefers-reduced-motion: reduce){.rise{animation:none}}`}</style>
    </div>
  );
}

function Card({ glass, title, right, children, delay = 0 }: { glass: React.CSSProperties; title: string; right?: React.ReactNode; children: React.ReactNode; delay?: number }) {
  return (
    <section className="rise rounded-[28px] p-5 shadow-[0_8px_32px_rgba(0,0,0,.18)] ring-1 ring-[var(--ring)]" style={{ ...glass, animationDelay: `${delay}ms` }}>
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
      <span className={`text-right tabular-nums ${strong ? "font-semibold" : "font-medium"}`}>{value}</span>
    </div>
  );
}

function WeeklyCard({ snap, glass, now, t, lang, accent }: { snap: Snapshot; glass: React.CSSProperties; now: number; t: Str; lang: Lang; accent: string }) {
  const remaining = Math.max(0, 100 - snap.weeklyUsedPct);
  const reset = new Date(snap.resetAt);
  const diffMs = reset.getTime() - now;
  const countdown = diffMs <= 0
    ? t.resetPassed
    : `${t.countdownPrefix} ${t.countdown(Math.floor(diffMs / 86400000), Math.floor((diffMs % 86400000) / 3600000), Math.floor((diffMs % 3600000) / 60000))}`;
  const r = 52, c = 2 * Math.PI * r;
  const ringColor = remaining === 0 ? "#ff3b30" : remaining <= 10 ? "#ff9500" : accent;
  return (
    <Card glass={glass} title={t.weeklyTitle}
      right={remaining === 0
        ? <span className="rounded-full bg-[rgba(255,59,48,.16)] px-3 py-1 text-sm font-medium text-[#ff453a]">{t.usedUp}</span>
        : remaining <= 10
          ? <span className="rounded-full bg-[rgba(255,149,0,.18)] px-3 py-1 text-sm font-medium text-[#ff9f0a]">{t.almostOut}</span>
          : undefined}>
      <div className="flex items-center gap-5">
        <div className="relative shrink-0" role="img" aria-label={t.weeklyAria(trim(remaining))}>
          <svg width="132" height="132" viewBox="0 0 132 132">
            <circle cx="66" cy="66" r={r} fill="none" stroke="var(--track)" strokeWidth="13" />
            <circle cx="66" cy="66" r={r} fill="none" stroke={ringColor} strokeWidth="13" strokeLinecap="round"
              strokeDasharray={c} strokeDashoffset={c * (1 - remaining / 100)} transform="rotate(-90 66 66)"
              style={{ transition: "stroke-dashoffset 1s cubic-bezier(.22,1,.36,1), stroke .4s" }} />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center text-[30px] font-bold tabular-nums">{trim(remaining)}%</div>
        </div>
        <div className="min-w-0">
          <p className="text-sm text-[var(--dim2)]">{snap.hasSubscription ? t.subRemaining : t.freeRemaining}</p>
          <p className="text-[44px] font-bold leading-tight tabular-nums">{trim(remaining)}<span className="text-[26px]">%</span></p>
          <p className="text-sm leading-relaxed text-[var(--sub)]">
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

function ExtraCard({ snap, history, glass, t, lang, accent }: { snap: Snapshot; history: HistoryPoint[]; glass: React.CSSProperties; t: Str; lang: Lang; accent: string }) {
  const prev = prevOf(history);
  const delta = prev ? snap.extraRemainingTokens - prev.extraRemainingTokens : 0;
  return (
    <Card glass={glass} title={t.extraTitle} delay={60}
      right={<span className="text-sm tabular-nums text-[var(--dim2)]">{t.usedPct(trim(snap.extraUsedPct))}</span>}>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <p className="text-[40px] font-bold leading-tight tabular-nums">{fmtTokens(snap.extraRemainingTokens, lang)}</p>
        <p className="text-[15px] text-[var(--sub)]">{t.tokenRemaining}</p>
      </div>
      <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-[var(--track)]" role="img" aria-label={t.extraBarAria(snap.extraUsedPct)}>
        <div className="h-full rounded-full transition-all duration-1000" style={{ width: `${Math.min(100, snap.extraUsedPct)}%`, background: accent }} />
      </div>
      <div className="mt-3">
        <Row label={t.exactRemaining} value={`${snap.extraRemainingTokens.toLocaleString(localeOf(lang))} token`} />
        <Row label={t.usedRatio} value={`${trim(snap.extraUsedPct)}%`} />
        {prev && <Row label={t.vsLastSync(fmtTime(prev.syncedAt, lang))} value={signed(`${fmtTokens(Math.abs(delta), lang)} token`, delta, lang)} />}
      </div>
    </Card>
  );
}

function DeltaCard({ history, glass, now, t, lang }: { history: HistoryPoint[]; glass: React.CSSProperties; now: number; t: Str; lang: Lang }) {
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
    <Card glass={glass} title={t.deltaTitle} delay={120}>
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
                <span className="border-t border-[var(--line)] pt-2 text-right font-medium tabular-nums">{row.vsPrev}</span>
                <span className="border-t border-[var(--line)] pt-2 text-right font-medium tabular-nums">{row.vsBase}</span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm leading-relaxed text-[var(--dim2)]">{t.deltaNote}</p>
        </>
      )}
    </Card>
  );
}

const METRICS = [
  { key: "cloud", labelKey: "metricCloud", color: null, get: (hh: HistoryPoint) => hh.cloudUsedGb, fmt: (v: number) => `${trim2(v)} GiB` },
  { key: "weekly", labelKey: "metricWeekly", color: "#ff9500", get: (hh: HistoryPoint) => hh.weeklyUsedPct, fmt: (v: number) => `${trim(v)}%` },
  { key: "extra", labelKey: "metricExtra", color: "#af52de", get: (hh: HistoryPoint) => hh.extraRemainingTokens / 1e8, fmt: (v: number, lang: Lang) => (lang === "en" ? `${trim2(v / 10)}B` : `${trim2(v)} 亿`) },
  { key: "media", labelKey: "metricMedia", color: "#34c759", get: (hh: HistoryPoint) => hh.imageFiles + hh.videoFiles, fmt: (v: number, lang: Lang) => STR[lang].files(Math.round(v)) },
] as const;

function HistoryCard({ history, glass, sound, t, lang, accent }: { history: HistoryPoint[]; glass: React.CSSProperties; sound: boolean; t: Str; lang: Lang; accent: string }) {
  const [metricKey, setMetricKey] = useState<(typeof METRICS)[number]["key"]>("cloud");
  const [sel, setSel] = useState<number | null>(null);
  const metric = METRICS.find((m) => m.key === metricKey) ?? METRICS[0];
  const metricLabel = t[metric.labelKey];
  const metricColor = metric.color ?? accent;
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
    <Card glass={glass} title={t.historyTitle} delay={180}>
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t.metricGroupAria}>
        {METRICS.map((m) => (
          <button key={m.key} type="button" aria-label={t[m.labelKey]} aria-pressed={metricKey === m.key}
            onClick={() => { blip(sound); setMetricKey(m.key); setSel(null); }}
            className={`rounded-full px-3.5 py-1.5 text-sm transition active:scale-95 ${metricKey === m.key ? "bg-[var(--chip-strong)] font-semibold shadow" : "bg-[var(--chip)] text-[var(--sub)]"}`}>
            {t[m.labelKey]}
          </button>
        ))}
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
                  className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1 transition active:scale-y-95">
                  <span className="w-full max-w-9 rounded-t-md transition-all"
                    style={{ height: `${heightPct}%`, background: metricColor, opacity: i === selIdx ? 1 : 0.42 }} />
                  <span className={`h-4 text-[10px] tabular-nums ${i === selIdx ? "font-bold" : "text-[var(--dim2)]"}`}>
                    {i % labelEvery === 0 || i === points.length - 1 ? fmtTime(p.syncedAt, lang) : ""}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[15px] leading-relaxed">
            <strong className="tabular-nums">{fmtDateTime(selPoint.syncedAt, lang, true)}</strong> · {metricLabel}{" "}
            <strong className="tabular-nums">{metric.fmt(metric.get(selPoint), lang)}</strong>
            {selPrev && <> · {t.vsPrevPoint} {signed(metric.fmt(Math.abs(metric.get(selPoint) - metric.get(selPrev)), lang), metric.get(selPoint) - metric.get(selPrev), lang)}</>}
          </p>
          <div className="mt-2 grid grid-cols-4 gap-2 text-center text-sm">
            {([[t.latest, values[values.length - 1] ?? 0], [t.min, min], [t.max, max], [t.avg, avg]] as const).map(([label, v]) => (
              <div key={label} className="rounded-2xl bg-[var(--chip)] px-1 py-2 ring-1 ring-[var(--ring)]">
                <p className="text-[var(--dim2)]">{label}</p>
                <p className="mt-0.5 font-semibold tabular-nums">{metric.fmt(v, lang)}</p>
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

function CloudCard({ snap, history, glass, t, lang, accent }: { snap: Snapshot; history: HistoryPoint[]; glass: React.CSSProperties; t: Str; lang: Lang; accent: string }) {
  const remaining = Math.max(0, snap.cloudTotalGb - snap.cloudUsedGb);
  const pct = snap.cloudTotalGb > 0 ? (snap.cloudUsedGb / snap.cloudTotalGb) * 100 : 0;
  const sorted = [...snap.cloudBreakdown].sort((a, b) => b.mb - a.mb);
  const usedMb = snap.cloudUsedGb * 1024;
  const prev = prevOf(history);
  const deltaMb = prev ? (snap.cloudUsedGb - prev.cloudUsedGb) * 1024 : 0;
  const colors = [accent, ...CLOUD_COLORS];
  return (
    <Card glass={glass} title={t.cloudTitle} delay={240}>
      <p className="text-[15px] text-[var(--sub)]">{t.cloudRemaining} <strong className="text-[40px] tabular-nums text-[var(--ink)]">{trim2(remaining)} GiB</strong></p>
      <p className="text-sm tabular-nums text-[var(--dim2)]">
        {t.cloudUsedOf(trim2(snap.cloudUsedGb), trim2(snap.cloudTotalGb), trim(pct))}
        {prev && <> · {t.vsLast} {signed(fmtMb(Math.abs(deltaMb)), deltaMb, lang)}</>}
      </p>
      <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-[var(--track)]" role="img" aria-label={t.cloudAria(trim(pct))}>
        {sorted.map((b, i) => (
          <div key={b.label} className="h-full transition-all duration-1000"
            style={{ width: snap.cloudTotalGb > 0 ? `${(b.mb / (snap.cloudTotalGb * 1024)) * 100}%` : 0, background: colors[i % colors.length] }} />
        ))}
      </div>
      <ul className="mt-3 flex flex-col gap-2 text-[15px]">
        {sorted.map((b, i) => (
          <li key={b.label} className="flex items-center gap-2">
            <span className="h-3 w-3 shrink-0 rounded-[4px]" style={{ background: colors[i % colors.length] }} />
            <span className="min-w-0 truncate text-[var(--sub)]">{b.label}</span>
            <span className="ml-auto shrink-0 tabular-nums text-[var(--dim2)]">{usedMb > 0 ? `${trim((b.mb / usedMb) * 100)}%` : "—"}</span>
            <span className="w-24 shrink-0 text-right font-medium tabular-nums">{fmtMb(b.mb)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-[var(--dim2)]">{t.cloudNote}</p>
    </Card>
  );
}

function MediaCard({ snap, history, glass, t, lang }: { snap: Snapshot; history: HistoryPoint[]; glass: React.CSSProperties; t: Str; lang: Lang }) {
  const total = snap.imageFiles + snap.videoFiles;
  const prev = prevOf(history);
  return (
    <Card glass={glass} title={t.mediaTitle} delay={300}>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-[var(--chip)] p-4 ring-1 ring-[var(--ring)]">
          <p className="text-sm text-[var(--dim2)]">{t.images}</p>
          <p className="mt-1 text-[26px] font-bold tabular-nums">{snap.imageFiles} <span className="text-sm font-medium">{lang === "zh" ? "个" : ""}</span></p>
          {prev && <p className="mt-1 text-sm tabular-nums text-[var(--dim2)]">{t.vsLast} {signed(t.files(Math.abs(snap.imageFiles - prev.imageFiles)), snap.imageFiles - prev.imageFiles, lang)}</p>}
        </div>
        <div className="rounded-2xl bg-[var(--chip)] p-4 ring-1 ring-[var(--ring)]">
          <p className="text-sm text-[var(--dim2)]">{t.videos}</p>
          <p className="mt-1 text-[26px] font-bold tabular-nums">{snap.videoFiles} <span className="text-sm font-medium">{lang === "zh" ? "个" : ""}</span></p>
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
    <div className="flex rounded-full bg-[var(--chip)] p-1 ring-1 ring-[var(--ring)]" role="group" aria-label={ariaLabel}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-label={o.label} aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`min-h-0 rounded-full px-3.5 py-1.5 text-sm transition active:scale-95 ${value === o.value ? "font-semibold shadow" : "text-[var(--sub)]"}`}
          style={value === o.value ? { background: accent, color: accentText } : undefined}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function SettingsCard({ glass, t, lang, setLang, opacity, setOpacity, blur, setBlur, sound, setSound, themeHex, setThemeHex, accent, accentText, modePref, setModePref, dark }: {
  glass: React.CSSProperties; t: Str; lang: Lang; setLang: (l: Lang) => void;
  opacity: number; setOpacity: (n: number) => void;
  blur: number; setBlur: (n: number) => void; sound: boolean; setSound: (b: boolean) => void;
  themeHex: string; setThemeHex: (hex: string) => void; accent: string; accentText: string;
  modePref: ModePref; setModePref: (m: ModePref) => void; dark: boolean;
}) {
  const [hexText, setHexText] = useState(themeHex);
  useEffect(() => { setHexText(themeHex); }, [themeHex]);
  const calibrated = accent !== themeHex;
  return (
    <Card glass={glass} title={t.settingsTitle} delay={360}>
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

      <p className="mt-4 text-[15px]">{t.themeColor}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label={t.themeColor}>
        {PRESETS.map((p) => {
          const selected = themeHex === p.hex;
          return (
            <button key={p.hex} type="button" aria-label={lang === "en" ? p.en : p.zh} aria-pressed={selected}
              onClick={() => { blip(sound); setThemeHex(p.hex); }}
              className="flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold text-white shadow-sm transition active:scale-90"
              style={{ background: p.hex, boxShadow: selected ? `0 0 0 2px var(--chip-strong), 0 0 0 4px ${p.hex}` : undefined }}>
              {selected ? "✓" : ""}
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <span className="text-sm text-[var(--dim2)]">{t.customColor}</span>
        <input type="color" aria-label={t.pickerAria} value={themeHex}
          onChange={(e) => setThemeHex(e.target.value)}
          className="h-9 w-12 shrink-0 cursor-pointer rounded-lg border border-[var(--line)] bg-transparent p-0.5" />
        <input type="text" aria-label={t.hexAria} value={hexText} spellCheck={false}
          placeholder="#RRGGBB" maxLength={7}
          onChange={(e) => {
            setHexText(e.target.value);
            const n = normalizeHex(e.target.value);
            if (n) setThemeHex(n);
          }}
          onBlur={() => setHexText(themeHex)}
          className="min-w-0 flex-1 rounded-xl bg-[var(--chip)] px-3 py-2 font-mono text-sm uppercase tabular-nums ring-1 ring-[var(--ring)] outline-none" />
        <span className="h-9 w-9 shrink-0 rounded-full shadow-sm ring-1 ring-[var(--ring)]" style={{ background: accent }} aria-hidden="true" />
      </div>
      {calibrated && <p className="mt-1.5 text-sm text-[var(--dim2)]">{t.calibrated} · {accent.toUpperCase()}</p>}

      <label htmlFor="opacity" className="mt-4 flex items-center justify-between text-[15px]">
        <span>{t.opacity}</span><span className="tabular-nums text-[var(--dim2)]">{opacity}%</span>
      </label>
      <input id="opacity" aria-label={t.opacity} type="range" min={15} max={90} value={opacity}
        onChange={(e) => setOpacity(Number(e.target.value))} className="w-full" style={{ accentColor: accent }} />
      <label htmlFor="blur" className="mt-2 flex items-center justify-between text-[15px]">
        <span>{t.blur}</span><span className="tabular-nums text-[var(--dim2)]">{blur}px</span>
      </label>
      <input id="blur" aria-label={t.blur} type="range" min={0} max={40} value={blur}
        onChange={(e) => setBlur(Number(e.target.value))} className="w-full" style={{ accentColor: accent }} />
      <div className="mt-2 flex items-center justify-between text-[15px]">
        <span>{t.sound}</span>
        <button type="button" role="switch" aria-checked={sound} aria-label={t.sound}
          onClick={() => { setSound(!sound); blip(!sound); }}
          className="h-8 w-14 rounded-full p-1 transition"
          style={{ background: sound ? accent : "var(--track)" }}>
          <span className={`block h-6 w-6 rounded-full bg-white shadow transition-transform ${sound ? "translate-x-6" : ""}`} />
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
