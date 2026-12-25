<div align="center">

<img src="assets/banner.png" alt="用量与账单 · Usage & Billing" width="100%">

# 📊 用量与账单 · Muse 版

**周额度、额外额度、云空间、媒体统计，一屏看清，全是实测真实数据。**

**Weekly quota, extra credit, cloud storage and media stats at a glance — all measured, never sample data.**

![UI](https://img.shields.io/badge/UI-Flat_iOS_Black%2FWhite-1c1c1e?style=flat-square)
![Bilingual](https://img.shields.io/badge/语言-中文_/_EN-34c759?style=flat-square)
![Theme](https://img.shields.io/badge/外观-明暗跟随系统-8e8e93?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-5ac8fa?style=flat-square)

[中文](#-中文) · [English](#-english)

</div>

---

## 🇨🇳 中文

### 这是什么

一个运行在 **Muse Space** 里的用量与账单面板：黑白扁平 iOS 原生风 UI（系统灰底白卡 / 纯黑深色、无拟物无渐变），打开自动同步，也可下拉刷新或点小「刷新」胶囊实时重测。数据由你自己的 Muse 同步任务实测后写入 Space 的快照表——**不用填任何接口地址或密码**，也没有第三方服务。

### 功能

| 板块 | 内容 |
| --- | --- |
| ⏳ 周额度 | 已用/剩余百分比、订阅状态、可用档位与价格、重置倒计时 |
| 🎁 额外额度 | 剩余词元精确值、已用百分比、较上次变化 |
| ☁️ 云空间 | 总量/已用/剩余 + 分类占比（工作文件/工具/Space/头像资产/用户文件/目标文件/其余） |
| 🖼️ 媒体统计 | 生成图片/视频文件数、媒体占用、平均每文件大小 |
| 🔀 变化明细 | 较上次同步 / 自首条快照的各项变化 |
| 📈 历史趋势 | 云空间/周额度/额外额度/媒体文件四指标，点选切换 |
| 🔄 真实刷新 | 同步中每 4 秒轮询，新快照落地才报完成并显示变化；超时/失败明确报错，不假装成功 |

- ⚫ **黑白扁平 iOS 风**：精致克制、无拟物无 AI 痕迹；已去掉主题色选择器，渐变百分比圈 + 指针点、云空间分类一类一色
- 🌙 **明暗自动适配**：默认实时跟随系统，另有浅色/深色手动档
- 🌐 **中英双语**：顶栏中 / EN 一键切换，全界面覆盖
- 🔄 **自动/下拉刷新**：打开自动同步、下拉刷新、主卡小刷新胶囊，同步状态行完成后自动隐藏
- 📱 **桌面小组件**：`usage` 小组件放桌面一眼看本周剩余百分比渐变圈 + 额外额度，15 分钟自动刷新；访客打开只显示拦截提示，看不到你的数据
- 🔐 **零凭据**：不填接口、不填密码；明暗/语言持久化保存在 Space 自己的数据库（仅所有者可读），不靠浏览器缓存

### 数据从哪来（如实说明）

点「同步」（或打开页面时快照超过 15 分钟自动同步、每小时静默同步）会启动一个后台同步任务，由你自己的 Muse 执行：

1. 读订阅状态：是否有订阅、周额度已用百分比、重置时间、额外额度剩余词元与已用百分比、可用档位价格。
2. 实测磁盘：云空间总量/已用与各目录分类占用。
3. 统计生成媒体文件数与占用。
4. 把实测值通过 `saveSnapshot` 动作写入 Space 快照表；页面轮询到新快照落地才显示完成。

没有独立 token 明细台账，所以不提供今日用量/对话分类拆分，也**绝不用示例数填充**；读不到的项目如实填 0。

### 教程

1. **建 Space**：把本仓库发给你的 Muse，说：`按这个源码建 Space，名字 用量与账单`。
2. **首次打开**：页面会自动同步一次，等新快照落地即显示你的真实数据；之后每小时静默刷新，也可随时点「同步」重测。
3. **个性化**：外观区选明暗档位与中/EN 语言，持久化存 Space 数据库。

### 说明

- 本仓库是 Space 源码，不含任何人的用量快照、账号数据或凭据；你的数据只存在你自己 Space 的数据库里。
- 侧边栏图标为扁平 SF 风格自绘图（橙底白色柱状图）。

---

## 🇬🇧 English

### What is this

A usage & billing dashboard that runs as a **Muse Space**: flat black/white iOS-native UI, auto-sync on open, pull-to-refresh or tap the small Refresh pill to re-measure live. Data is measured by your own Muse sync task and written into the Space's snapshot table — **no API endpoint or password to fill in**, no third-party service.

### Features

| Section | Contents |
| --- | --- |
| ⏳ Weekly quota | Used/remaining %, subscription status, available plans & prices, reset countdown |
| 🎁 Extra credit | Exact remaining tokens, used %, change since last sync |
| ☁️ Cloud storage | Total/used/free + category breakdown (files/tools/spaces/avatars/user files/goals/other) |
| 🖼️ Media stats | Generated image/video file counts, media size, average per file |
| 🔀 Changes | Deltas vs. previous sync and since the first snapshot |
| 📈 History trends | Storage / weekly quota / extra credit / media files, tap to switch |
| 🔄 Honest refresh | Polls every 4s while syncing; only reports done when a new snapshot lands, with a change summary; timeouts/failures are reported, never faked |

- ⚫ **Flat black/white iOS style**: theme-color picker removed; gradient percentage ring with pointer dot, per-category storage colors
- 🌙 **Auto light/dark**: follows the system in real time by default, with manual light/dark options
- 🌐 **Bilingual**: 中 / EN toggle in the header, full UI coverage
- 🔄 **Auto / pull-to-refresh**: syncs on open, pull down to refresh, status line auto-hides when done
- 📱 **Home-screen widget**: the `usage` widget shows the weekly-remaining gradient ring + extra credit at a glance, auto-refreshing every 15 minutes; guests only see a blocked notice, never your data
- 🔐 **Zero credentials**: nothing to configure; mode/language persist in the Space database (owner-only), not browser cache

### Where the data comes from (honestly)

Tapping Sync (or opening the page with a snapshot older than 15 minutes, plus an hourly silent sync) starts a background task run by your own Muse:

1. Reads subscription status: subscription or not, weekly quota used %, reset time, extra credit remaining/used %, plan prices.
2. Measures disk usage: cloud storage total/used and per-directory breakdown.
3. Counts generated media files and their size.
4. Writes the measured values via the `saveSnapshot` action; the page polls until the new snapshot lands before reporting success.

There is no separate token ledger, so no today-usage or per-chat split is shown, and **sample numbers are never used as filler**; anything unreadable is honestly 0.

### Tutorial

1. **Create the Space**: send this repo to your Muse and say: `Build a Space from this source, name it Usage & Billing`.
2. **First open**: it syncs once automatically; your real data appears when the first snapshot lands. It then refreshes hourly, or tap Sync anytime.
3. **Personalize**: pick light/dark mode and 中/EN language in Appearance — persisted in the Space database.

### Notes

- This repo is Space source code only — no one's usage snapshots, account data, or credentials; your data lives only in your own Space database.
- Sidebar icon is a hand-drawn flat SF-style glyph (white bar chart on orange).

---

<div align="center">

**MuTu 利用 Muse app 制作 / Made by MuTu using the Muse app**

MIT License

</div>
