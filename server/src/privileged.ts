// 特权层：订阅状态直测。特权 worker 在隔离文件系统里（home 下只有
// workspace 子树，总量约 3.9 GiB），测不到真实云空间磁盘——沙箱实测
// 证实，硬测会写出 0 值假快照。磁盘/媒体仍由 agent 任务实测回写；
// 但 subscription-status 是服务型 CLI，在隔离环境里返回真实账户数据，
// 约 1 秒。这里只测订阅，actions 解析后把数值交给 agent 一并落快照，
// 省掉 agent 自己跑订阅命令与解析的往返和出错面。
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";

export const contracts = definePrivilegedContracts({
  measureSubscription: {
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      subscriptionText: z.string(),
    }),
    timeoutMs: 30000,
  },
});

export const handlers = definePrivilegedHandlers(contracts, {
  async measureSubscription() {
    const abs = "/opt/hatch/bin/subscription-status";
    const cmd = existsSync(abs) ? abs : "subscription-status";
    const text = await new Promise<string>((resolve) => {
      execFile(
        cmd,
        ["overview"],
        {
          timeout: 20000,
          maxBuffer: 1024 * 1024,
          // 隔离环境默认 UTC，重置时间会输出 "6:18 AM UTC"；固定上海
          // 时区与页面口径一致（解析器也兼容 UTC 写法兜底）。
          env: { ...process.env, TZ: "Asia/Shanghai" },
        },
        (_err, stdout) => resolve((stdout ?? "").trim()),
      );
    });
    return text
      ? { ok: true, error: "", subscriptionText: text }
      : { ok: false, error: "subscription-status 无输出", subscriptionText: "" };
  },
});
