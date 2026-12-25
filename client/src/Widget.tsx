// Desktop widget: this week's remaining quota as the same red→orange→
// yellow→green gradient ring with pointer dot as the main card, plus the
// extra credit balance and the reset countdown — one glance, no tap needed
// (tapping opens the Space). Data is the latest synced snapshot via the
// same getUsage action the app uses; language follows the owner's persisted
// setting, light/dark follows the host via light-dark() in the Space's own
// flat black/white iOS palette. No controls: home screens show a picture.

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { WidgetFrame, useWidgetBox, useWidgetSize } from "./widget-kit";

type Snapshot = NonNullable<ApiResponse<typeof api, "getUsage">["snapshot"]>;
type Lang = "zh" | "en";

/* Space palette (flat iOS black/white), resolved against the host's
   light/dark choice rather than the device setting. */
const VARS = {
  "--w-ink": "light-dark(#1c1c1e, #f5f5f7)",
  "--w-sub": "light-dark(#3a3a3c, #d1d1d6)",
  "--w-dim": "light-dark(#8e8e93, #98989f)",
  "--w-track": "light-dark(#e5e5ea, #2c2c2e)",
  "--w-line": "light-dark(#e5e5ea, #38383a)",
  "--w-green": "light-dark(#248a3d, #30d158)",
  "--w-red": "light-dark(#d70015, #ff453a)",
  "--w-blue": "light-dark(#007aff, #0a84ff)",
  color: "var(--w-ink)",
} as React.CSSProperties;

const STR = {
  zh: {
    weekly: "本周剩余",
    extra: "额外额度",
    extraShort: (v: string) => `额外 ${v}`,
    tokenRemaining: "token 剩余",
    plenty: "额度充足",
    almostOut: "快用完了",
    usedUp: "本周已用完",
    resetAt: (d: string) => `${d} 重置`,
    countdown: (d: number, h: number, m: number) =>
      d > 0 ? `还有 ${d} 天 ${h} 小时 ${m} 分钟` : `还有 ${h} 小时 ${m} 分钟`,
    countdownShort: (d: number, h: number, m: number) =>
      d > 0 ? `还有 ${d} 天 ${h} 小时` : `还有 ${h} 小时 ${m} 分钟`,
    resetPassed: "已到重置时间，等待同步",
    usedPct: (p: string) => `已用 ${p}%`,
    cloud: "云空间",
    cloudUsed: (used: string, total: string) => `已用 ${used} / 共 ${total}`,
    syncedAt: (d: string) => `同步于 ${d}`,
    loading: "加载中…",
    noData: "暂无数据",
    noDataBody: "打开用量与账单同步一次",
    loadFail: "加载失败",
    loadFailBody: "点开用量与账单重试",
    aria: (p: string) => `本周剩余 ${p}%`,
  },
  en: {
    weekly: "Left this week",
    extra: "Extra credit",
    extraShort: (v: string) => `Extra ${v}`,
    tokenRemaining: "tokens left",
    plenty: "Plenty left",
    almostOut: "Almost out",
    usedUp: "Used up this week",
    resetAt: (d: string) => `Resets ${d}`,
    countdown: (d: number, h: number, m: number) =>
      d > 0 ? `in ${d}d ${h}h ${m}m` : `in ${h}h ${m}m`,
    countdownShort: (d: number, h: number, m: number) =>
      d > 0 ? `in ${d}d ${h}h` : `in ${h}h ${m}m`,
    resetPassed: "Reset due, awaiting sync",
    usedPct: (p: string) => `${p}% used`,
    cloud: "Cloud storage",
    cloudUsed: (used: string, total: string) => `${used} of ${total} used`,
    syncedAt: (d: string) => `Synced ${d}`,
    loading: "Loading…",
    noData: "No data yet",
    noDataBody: "Open Usage & Billing to sync",
    loadFail: "Couldn't load",
    loadFailBody: "Tap to open and retry",
    aria: (p: string) => `${p}% left this week`,
  },
} as const;

/* Same gradient stops as the main card: color keyed to the absolute
   percentage position, so a short arc stays red/orange. */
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
function fmtGb(gb: number): string {
  return `${trim2(gb)} GB`;
}

/** Gradient ring with pointer dot, same construction as the main card. */
function GradientRing({ remaining, size, label }: { remaining: number; size: number; label: string }) {
  const stroke = 8;
  const r = size / 2 - stroke / 2 - 2;
  const c = 2 * Math.PI * r;
  const frac = Math.min(1, Math.max(0, remaining / 100));
  const segments = 72;
  const endAngle = (-90 + frac * 360) * (Math.PI / 180);
  const dotX = size / 2 + r * Math.cos(endAngle);
  const dotY = size / 2 + r * Math.sin(endAngle);
  const endColor = ringColor(frac);
  return (
    <div className="relative shrink-0" role="img" aria-label={label} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ overflow: "visible" }} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--w-track)" strokeWidth={stroke} />
        {frac > 0 && Array.from({ length: segments }, (_, i) => {
          const segFrac = frac / segments;
          const mid = (i + 0.5) * segFrac;
          return (
            <circle key={i} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={ringColor(mid)} strokeWidth={stroke}
              strokeDasharray={`${segFrac * c + 0.6} ${c}`}
              strokeDashoffset={-i * segFrac * c}
              transform={`rotate(-90 ${size / 2} ${size / 2})`} />
          );
        })}
        {frac > 0 && frac < 1 && <circle cx={size / 2} cy={size / 2 - r} r="4" fill={ringColor(0)} />}
        <circle cx={dotX} cy={dotY} r="9" fill={endColor} opacity="0.22" />
        <circle cx={dotX} cy={dotY} r="4.5" fill="#ffffff"
          style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.25))" }} />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center font-medium tabular-nums"
        style={{ fontSize: Math.round(size * 0.24) }}>
        {trim(remaining)}
        <span className="font-medium" style={{ fontSize: Math.max(11, Math.round(size * 0.14)), color: "var(--w-dim)" }}>%</span>
      </div>
    </div>
  );
}

function ExtraBar({ usedPct }: { usedPct: number }) {
  const remainingPct = Math.max(0, 100 - Math.min(100, usedPct));
  return (
    <div className="h-1.5 overflow-hidden rounded-full" style={{ background: "var(--w-track)" }} aria-hidden="true">
      <div className="h-full rounded-full"
        style={{ width: `${remainingPct}%`, background: ringColor(remainingPct / 100) }} />
    </div>
  );
}

export function Widget() {
  return (
    <WidgetFrame>
      <WidgetBody />
    </WidgetFrame>
  );
}

function WidgetBody() {
  const size = useWidgetSize();
  const box = useWidgetBox();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const usage = useQuery({
    queryKey: ["usage"],
    queryFn: () => api.getUsage({}),
    refetchInterval: 60000,
  });
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.getSettings({}),
    staleTime: Infinity,
  });
  const lang: Lang = settings.data?.persisted ? settings.data.lang : "zh";
  const t = STR[lang];
  const snap: Snapshot | null = usage.data?.snapshot ?? null;

  const wrap = (children: React.ReactNode) => (
    <div className="flex h-full flex-col px-3" style={VARS}>{children}</div>
  );

  if (!snap) {
    const title = usage.isError ? t.loadFail : usage.isPending ? t.loading : t.noData;
    const body = usage.isError ? t.loadFailBody : usage.isPending ? "" : t.noDataBody;
    return wrap(
      <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center">
        <p className="text-[15px] font-medium">{title}</p>
        {body && <p className="text-[12px]" style={{ color: "var(--w-dim)" }}>{body}</p>}
      </div>,
    );
  }

  const remaining = Math.max(0, 100 - snap.weeklyUsedPct);
  const low = remaining <= 20;
  const status = remaining === 0 ? t.usedUp : low ? t.almostOut : t.plenty;
  const statusColor = low ? "var(--w-red)" : "var(--w-green)";
  const reset = new Date(snap.resetAt);
  const diffMs = reset.getTime() - now;
  const countdown = diffMs <= 0
    ? t.resetPassed
    : t.countdown(Math.floor(diffMs / 86400000), Math.floor((diffMs % 86400000) / 3600000), Math.floor((diffMs % 3600000) / 60000));
  const resetText = reset.toLocaleString(lang === "en" ? "en-US" : "zh-CN", {
    weekday: "short", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    timeZone: "Asia/Shanghai",
  });
  const extraText = fmtTokens(snap.extraRemainingTokens, lang);
  const ringLabel = t.aria(trim(remaining));

  // Small / watch: ring leads, extra + countdown as supporting lines.
  if (size === "small" || size === "watch" || size === "watch_round") {
    const round = size === "watch_round";
    const ringSize = round
      ? Math.max(60, Math.min(80, Math.floor(box.width * 0.42)))
      : Math.max(68, Math.min(76, box.height - 94));
    const countdownShort = diffMs <= 0
      ? t.resetPassed
      : t.countdownShort(Math.floor(diffMs / 86400000), Math.floor((diffMs % 86400000) / 3600000), Math.floor((diffMs % 3600000) / 60000));
    return wrap(
      <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center">
        <p className="text-[11px] font-medium leading-[13px]" style={{ color: "var(--w-dim)" }}>{t.weekly}</p>
        <GradientRing remaining={remaining} size={ringSize} label={ringLabel} />
        <p className="whitespace-nowrap text-[13px] font-medium leading-[16px] tabular-nums">{t.extraShort(extraText)}</p>
        {!round && (
          <p className="whitespace-nowrap text-[11px] leading-[13px] tabular-nums" style={{ color: "var(--w-dim)" }}>{countdownShort}</p>
        )}
      </div>,
    );
  }

  const info = (
    <div className="min-w-0 flex-1">
      <p className="text-[12px] font-medium leading-[15px]" style={{ color: "var(--w-dim)" }}>{t.weekly}</p>
      <p className="mt-0.5 text-[15px] font-medium leading-[19px]" style={{ color: statusColor }}>{status}</p>
      <p className="mt-1 whitespace-nowrap text-[13px] leading-[18px] tabular-nums" style={{ color: "var(--w-sub)" }}>
        {t.resetAt(resetText)}
        <br />{countdown}
      </p>
    </div>
  );

  if (size === "medium") {
    const ringSize = Math.max(84, Math.min(100, box.height - 68));
    return wrap(
      <div className="flex flex-1 items-center gap-4">
        <GradientRing remaining={remaining} size={ringSize} label={ringLabel} />
        <div className="min-w-0 flex-1">
          {info}
          <div className="mt-2 border-t pt-2" style={{ borderColor: "var(--w-line)" }}>
            <div className="flex items-baseline justify-between gap-2 whitespace-nowrap">
              <p className="text-[13px] leading-[17px] tabular-nums">
                <span style={{ color: "var(--w-dim)" }}>{t.extra} </span>
                <span className="font-medium">{extraText}</span>
                <span style={{ color: "var(--w-sub)" }}> token</span>
              </p>
              <p className="text-[12px] font-medium leading-[17px] tabular-nums"
                style={{ color: snap.extraUsedPct >= 90 ? "var(--w-red)" : "var(--w-green)" }}>
                {t.usedPct(trim(snap.extraUsedPct))}
              </p>
            </div>
            <div className="mt-1.5"><ExtraBar usedPct={snap.extraUsedPct} /></div>
          </div>
        </div>
      </div>,
    );
  }

  // Large: ring + reset up top, extra credit and cloud storage below.
  const ringSize = Math.max(104, Math.min(132, Math.floor(box.width * 0.36)));
  const cloudPct = snap.cloudTotalGb > 0 ? Math.min(100, (snap.cloudUsedGb / snap.cloudTotalGb) * 100) : 0;
  const syncedText = new Date(snap.syncedAt).toLocaleString(lang === "en" ? "en-US" : "zh-CN", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai",
  });
  return wrap(
    <div className="flex flex-1 flex-col justify-center gap-4">
      <div className="flex items-center gap-5">
        <GradientRing remaining={remaining} size={ringSize} label={ringLabel} />
        {info}
      </div>
      <div className="border-t pt-3" style={{ borderColor: "var(--w-line)" }}>
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[13px]" style={{ color: "var(--w-dim)" }}>{t.extra}</p>
          <p className="text-[12px] font-medium tabular-nums"
            style={{ color: snap.extraUsedPct >= 90 ? "var(--w-red)" : "var(--w-green)" }}>
            {t.usedPct(trim(snap.extraUsedPct))}
          </p>
        </div>
        <p className="mt-0.5 text-[22px] font-medium leading-tight tabular-nums">
          {extraText} <span className="text-[13px] font-normal" style={{ color: "var(--w-sub)" }}>{t.tokenRemaining}</span>
        </p>
        <div className="mt-2"><ExtraBar usedPct={snap.extraUsedPct} /></div>
      </div>
      <div className="border-t pt-3" style={{ borderColor: "var(--w-line)" }}>
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[13px]" style={{ color: "var(--w-dim)" }}>{t.cloud}</p>
          <p className="text-[13px] tabular-nums" style={{ color: "var(--w-sub)" }}>
            {t.cloudUsed(fmtGb(snap.cloudUsedGb), fmtGb(snap.cloudTotalGb))}
          </p>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full" style={{ background: "var(--w-track)" }} aria-hidden="true">
          <div className="h-full rounded-full" style={{ width: `${cloudPct}%`, background: "var(--w-blue)" }} />
        </div>
        <p className="mt-2 text-[11px] tabular-nums" style={{ color: "var(--w-dim)" }}>{t.syncedAt(syncedText)}</p>
      </div>
    </div>,
  );
}
