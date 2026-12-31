import fs from 'node:fs/promises';
import path from 'node:path';
import { ReminderItem } from '../../shared/types';

export interface CreateReminderInput {
  title: string;
  delaySeconds: number;
  kind?: 'reminder' | 'pomodoro';
}

export interface ReminderListeners {
  onFire?: (item: ReminderItem) => void;
  onChange?: (items: ReminderItem[]) => void;
}

const MAX_RETAINED_ITEMS = 60;

export class ReminderManager {
  private readonly filePath: string;
  private items: ReminderItem[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners: ReminderListeners = {};

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  setListeners(listeners: ReminderListeners): void {
    this.listeners = listeners;
  }

  async load(): Promise<ReminderItem[]> {
    try {
      const raw = (await fs.readFile(this.filePath, 'utf-8')).replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.items = parsed.filter(
          (x): x is ReminderItem =>
            Boolean(x) &&
            typeof x.id === 'string' &&
            typeof x.title === 'string' &&
            typeof x.triggerAt === 'number'
        );
      }
    } catch {
      this.items = [];
    }

    // Mark stale overdue items from previous sessions (> 5 min past) as fired so they don't spam on launch
    const now = Date.now();
    let mutated = false;
    for (const item of this.items) {
      if (item.status === 'pending' && now - item.triggerAt > 5 * 60 * 1000) {
        item.status = 'fired';
        item.firedAt = item.triggerAt;
        mutated = true;
      }
    }
    if (mutated) {
      await this.save();
    }
    return this.getAll();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 1000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getAll(): ReminderItem[] {
    return [...this.items].sort((a, b) => {
      if (a.status === 'pending' && b.status !== 'pending') return -1;
      if (a.status !== 'pending' && b.status === 'pending') return 1;
      return a.triggerAt - b.triggerAt;
    });
  }

  getPending(): ReminderItem[] {
    return this.items
      .filter((item) => item.status === 'pending')
      .sort((a, b) => a.triggerAt - b.triggerAt);
  }

  async createReminder(input: CreateReminderInput): Promise<ReminderItem> {
    const cleanTitle = input.title.trim().slice(0, 80) || '定时提醒';
    const clampedSec = Math.max(5, Math.min(7 * 24 * 3600, Math.round(input.delaySeconds)));
    const now = Date.now();
    const item: ReminderItem = {
      id: `rem-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      title: cleanTitle,
      kind: input.kind === 'pomodoro' ? 'pomodoro' : 'reminder',
      createdAt: now,
      triggerAt: now + clampedSec * 1000,
      status: 'pending'
    };

    this.items.push(item);
    this.trimHistory();
    await this.save();
    this.listeners.onChange?.(this.getAll());
    return item;
  }

  async cancelReminder(idOrKeyword: string): Promise<ReminderItem | null> {
    const query = idOrKeyword.trim().toLowerCase();
    if (!query) return null;

    const target =
      this.items.find((i) => i.status === 'pending' && i.id.toLowerCase() === query) ??
      this.items.find(
        (i) => i.status === 'pending' && i.title.toLowerCase().includes(query)
      );

    if (!target) return null;
    target.status = 'cancelled';
    await this.save();
    this.listeners.onChange?.(this.getAll());
    return target;
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    const due = this.items.filter(
      (item) => item.status === 'pending' && item.triggerAt <= now
    );
    if (due.length === 0) return;

    for (const item of due) {
      item.status = 'fired';
      item.firedAt = now;
    }

    await this.save();
    this.listeners.onChange?.(this.getAll());
    for (const item of due) {
      this.listeners.onFire?.(item);
    }
  }

  private trimHistory(): void {
    if (this.items.length <= MAX_RETAINED_ITEMS) return;
    const pending = this.items.filter((i) => i.status === 'pending');
    const finished = this.items
      .filter((i) => i.status !== 'pending')
      .sort((a, b) => (b.firedAt ?? b.createdAt) - (a.firedAt ?? a.createdAt))
      .slice(0, Math.max(10, MAX_RETAINED_ITEMS - pending.length));
    this.items = [...pending, ...finished];
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(this.items, null, 2), 'utf-8');
  }
}
