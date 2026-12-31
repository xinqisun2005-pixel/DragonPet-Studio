import os from 'node:os';
import { AgentProactiveEvent, AppConfig, SystemSnapshot } from '../../shared/types';

interface CpuTotals {
  idle: number;
  total: number;
}

function readCpuTotals(): CpuTotals {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total +=
      cpu.times.user +
      cpu.times.nice +
      cpu.times.sys +
      cpu.times.idle +
      cpu.times.irq;
  }
  return { idle, total };
}

function formatLocalTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export class SystemMonitor {
  private prevCpu: CpuTotals = readCpuTotals();
  private lastCpuPercent = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private cpuHighStreak = 0;
  private memHighStreak = 0;
  private lastAlertAt: Record<string, number> = {};

  getSnapshot(): SystemSnapshot {
    const curCpu = readCpuTotals();
    const totalDiff = curCpu.total - this.prevCpu.total;
    const idleDiff = curCpu.idle - this.prevCpu.idle;

    if (totalDiff > 0) {
      const busy = Math.max(0, Math.min(100, ((totalDiff - idleDiff) / totalDiff) * 100));
      this.lastCpuPercent = Math.round(busy * 10) / 10;
      this.prevCpu = curCpu;
    }

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const memoryUsedPercent =
      totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0;

    const cpus = os.cpus();
    const now = new Date();

    return {
      cpuPercent: this.lastCpuPercent,
      memoryUsedPercent,
      memoryUsedGb: Math.round((usedMem / 1024 ** 3) * 100) / 100,
      memoryTotalGb: Math.round((totalMem / 1024 ** 3) * 100) / 100,
      uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
      platform: `${os.platform()} ${os.release()}`,
      cpuModel: cpus[0]?.model?.trim() || 'Unknown CPU',
      cpuCores: cpus.length,
      localTime: formatLocalTime(now),
      hour: now.getHours(),
      sampledAt: now.getTime()
    };
  }

  startProactiveLoop(
    getConfig: () => AppConfig,
    onEvent: (event: AgentProactiveEvent) => void
  ): void {
    this.stop();
    // Run every 30s internally and respect config.agent.proactiveCare.checkIntervalSec
    let lastCheckedAt = 0;
    this.timer = setInterval(() => {
      const config = getConfig();
      const care = config.agent?.proactiveCare;
      if (!config.agent?.enabled || !config.agent.tools.systemMonitor || !care?.enabled) {
        return;
      }

      const now = Date.now();
      const intervalMs = Math.max(30, care.checkIntervalSec || 120) * 1000;
      if (now - lastCheckedAt < intervalMs) {
        return;
      }
      lastCheckedAt = now;

      const snap = this.getSnapshot();
      const cooldownMs = Math.max(5, care.cooldownMinutes || 20) * 60 * 1000;

      // 1. CPU high-load check (requires 2 consecutive samples to avoid brief spike alerts)
      if (snap.cpuPercent >= care.cpuThresholdPercent) {
        this.cpuHighStreak += 1;
        if (this.cpuHighStreak >= 2 && this.canAlert('system_cpu', now, cooldownMs)) {
          this.lastAlertAt.system_cpu = now;
          this.cpuHighStreak = 0;
          onEvent({
            id: `care-cpu-${now}`,
            source: 'system_cpu',
            text: `哇，电脑 CPU 占用已经飙到 ${snap.cpuPercent}% 啦！是不是跑了很重的程序？要不要顺手检查一下呀~`,
            mood: 'surprised',
            speakTts: config.agent.ttsEnabled,
            timestamp: now
          });
          return;
        }
      } else {
        this.cpuHighStreak = 0;
      }

      // 2. Memory high-load check
      if (snap.memoryUsedPercent >= care.memoryThresholdPercent) {
        this.memHighStreak += 1;
        if (this.memHighStreak >= 2 && this.canAlert('system_memory', now, cooldownMs)) {
          this.lastAlertAt.system_memory = now;
          this.memHighStreak = 0;
          onEvent({
            id: `care-mem-${now}`,
            source: 'system_memory',
            text: `内存已经用掉 ${snap.memoryUsedPercent}%（${snap.memoryUsedGb}/${snap.memoryTotalGb} GB）咯，小心卡顿，可以关掉几个闲置标签页~`,
            mood: 'surprised',
            speakTts: config.agent.ttsEnabled,
            timestamp: now
          });
          return;
        }
      } else {
        this.memHighStreak = 0;
      }

      // 3. Late-night care check
      const isLateNight =
        snap.hour >= care.lateNightHour || (snap.hour >= 0 && snap.hour < 5);
      const lateNightCooldownMs = Math.max(cooldownMs, 45 * 60 * 1000);
      if (isLateNight && this.canAlert('late_night', now, lateNightCooldownMs)) {
        this.lastAlertAt.late_night = now;
        onEvent({
          id: `care-night-${now}`,
          source: 'late_night',
          text: `现在都 ${snap.localTime.slice(11, 16)} 啦，还在熬夜敲代码吗？记得喝口水，早点保存进度去休息哦~`,
          mood: 'sleepy',
          speakTts: config.agent.ttsEnabled,
          timestamp: now
        });
      }
    }, 30000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private canAlert(key: string, now: number, cooldownMs: number): boolean {
    const prev = this.lastAlertAt[key] ?? 0;
    return now - prev >= cooldownMs;
  }
}
