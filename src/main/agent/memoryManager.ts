import fs from 'node:fs/promises';
import path from 'node:path';
import { MemoryCategory, MemoryEntry } from '../../shared/types';

export interface SaveMemoryInput {
  content: string;
  category?: MemoryCategory;
  tags?: string[];
  importance?: number;
}

const MAX_MEMORIES = 120;

/**
 * Lightweight bilingual tokenizer (Chinese bigrams + ASCII words)
 * for zero-dependency semantic/keyword memory retrieval.
 */
function tokenize(text: string): Set<string> {
  const normalized = text.toLowerCase().trim();
  const tokens = new Set<string>();

  const asciiWords = normalized.match(/[a-z0-9_.-]{2,}/g) ?? [];
  for (const w of asciiWords) tokens.add(w);

  const cjkRuns = normalized.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.add(run.slice(i, i + 2));
      }
      if (run.length <= 6) tokens.add(run);
    }
  }
  return tokens;
}

export class MemoryManager {
  private readonly filePath: string;
  private entries: MemoryEntry[] = [];
  private onChange?: (entries: MemoryEntry[]) => void;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  setChangeListener(cb: (entries: MemoryEntry[]) => void): void {
    this.onChange = cb;
  }

  async load(): Promise<MemoryEntry[]> {
    try {
      const raw = (await fs.readFile(this.filePath, 'utf-8')).replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.entries = parsed.filter(
          (x): x is MemoryEntry =>
            Boolean(x) && typeof x.id === 'string' && typeof x.content === 'string'
        );
      }
    } catch {
      this.entries = [];
    }
    return this.getAll();
  }

  getAll(): MemoryEntry[] {
    return [...this.entries].sort((a, b) => {
      if (b.importance !== a.importance) return b.importance - a.importance;
      return b.updatedAt - a.updatedAt;
    });
  }

  async saveMemory(input: SaveMemoryInput): Promise<MemoryEntry> {
    const content = input.content.trim().slice(0, 260);
    if (!content) {
      throw new Error('记忆内容不能为空。');
    }

    const category: MemoryCategory =
      input.category === 'profile' || input.category === 'preference'
        ? input.category
        : 'note';
    const importance = Math.max(1, Math.min(5, Math.round(input.importance ?? 3)));
    const tags = Array.isArray(input.tags)
      ? input.tags
          .map((t) => String(t).trim())
          .filter(Boolean)
          .slice(0, 6)
      : [];

    const now = Date.now();
    // Deduplicate exact or near-identical memory
    const existing = this.entries.find(
      (e) => e.content.toLowerCase() === content.toLowerCase()
    );
    if (existing) {
      existing.category = category;
      existing.importance = Math.max(existing.importance, importance);
      existing.tags = Array.from(new Set([...existing.tags, ...tags])).slice(0, 6);
      existing.updatedAt = now;
      await this.save();
      this.onChange?.(this.getAll());
      return existing;
    }

    const entry: MemoryEntry = {
      id: `mem-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      content,
      category,
      tags,
      importance,
      createdAt: now,
      updatedAt: now
    };
    this.entries.unshift(entry);
    if (this.entries.length > MAX_MEMORIES) {
      this.entries = this.getAll().slice(0, MAX_MEMORIES);
    }

    await this.save();
    this.onChange?.(this.getAll());
    return entry;
  }

  search(query: string, limit = 6): MemoryEntry[] {
    const clean = query.trim();
    if (!clean) {
      return this.getAll().slice(0, limit);
    }

    const qLower = clean.toLowerCase();
    const qTokens = tokenize(clean);

    const scored = this.entries
      .map((entry) => {
        const haystack = `${entry.content} ${entry.tags.join(' ')} ${entry.category}`.toLowerCase();
        let score = 0;

        if (haystack.includes(qLower)) {
          score += 6;
        }

        const eTokens = tokenize(haystack);
        let overlap = 0;
        for (const tok of qTokens) {
          if (eTokens.has(tok)) overlap += 1;
        }
        if (qTokens.size > 0 && overlap > 0) {
          score += (overlap / qTokens.size) * 5;
        }

        if (score > 0) {
          score += entry.importance * 0.25;
        }
        return { entry, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt);

    return scored.slice(0, limit).map((s) => s.entry);
  }

  async deleteMemory(idOrKeyword: string): Promise<MemoryEntry | null> {
    const q = idOrKeyword.trim().toLowerCase();
    if (!q) return null;

    let idx = this.entries.findIndex((e) => e.id.toLowerCase() === q);
    if (idx < 0) {
      idx = this.entries.findIndex((e) => e.content.toLowerCase().includes(q));
    }
    if (idx < 0) return null;

    const [removed] = this.entries.splice(idx, 1);
    await this.save();
    this.onChange?.(this.getAll());
    return removed;
  }

  async clearAll(): Promise<void> {
    this.entries = [];
    await this.save();
    this.onChange?.([]);
  }

  buildCoreMemoryPrompt(maxItems = 8): string {
    if (this.entries.length === 0) return '';
    const prioritized = [...this.entries]
      .sort((a, b) => {
        const catWeight = (c: MemoryCategory) =>
          c === 'profile' ? 3 : c === 'preference' ? 2 : 1;
        const diff = catWeight(b.category) - catWeight(a.category);
        if (diff !== 0) return diff;
        if (b.importance !== a.importance) return b.importance - a.importance;
        return b.updatedAt - a.updatedAt;
      })
      .slice(0, maxItems);

    const catLabel: Record<MemoryCategory, string> = {
      profile: '画像',
      preference: '偏好',
      note: '备忘'
    };

    const lines = prioritized.map((m) => `- [${catLabel[m.category]}] ${m.content}`);
    return [
      '【已记住的用户长期记忆（可自然参考，无需每次生硬复述）】',
      ...lines
    ].join('\n');
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(this.entries, null, 2), 'utf-8');
  }
}
