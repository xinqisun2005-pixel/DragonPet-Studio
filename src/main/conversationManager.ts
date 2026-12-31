import fs from 'node:fs/promises';
import path from 'node:path';
import { ConversationSession } from '../shared/types';

const MAX_SESSIONS = 40;
const MAX_MESSAGES_PER_SESSION = 60;

export class ConversationManager {
  private readonly filePath: string;
  private sessions: ConversationSession[] = [];

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async load(): Promise<ConversationSession[]> {
    try {
      const raw = (await fs.readFile(this.filePath, 'utf-8')).replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.sessions = parsed.filter(
          (s): s is ConversationSession =>
            Boolean(s) && typeof s.id === 'string' && Array.isArray(s.messages)
        );
      }
    } catch {
      this.sessions = [];
    }
    return this.getAll();
  }

  getAll(): ConversationSession[] {
    return [...this.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async upsert(session: ConversationSession): Promise<ConversationSession[]> {
    const trimmed: ConversationSession = {
      ...session,
      title: (session.title || '新对话').trim().slice(0, 48),
      updatedAt: session.updatedAt || Date.now(),
      messages: session.messages.slice(-MAX_MESSAGES_PER_SESSION)
    };
    const idx = this.sessions.findIndex((s) => s.id === trimmed.id);
    if (idx >= 0) {
      this.sessions[idx] = trimmed;
    } else {
      this.sessions.unshift(trimmed);
    }
    if (this.sessions.length > MAX_SESSIONS) {
      this.sessions = this.getAll().slice(0, MAX_SESSIONS);
    }
    await this.save();
    return this.getAll();
  }

  async remove(sessionId: string): Promise<ConversationSession[]> {
    this.sessions = this.sessions.filter((s) => s.id !== sessionId);
    await this.save();
    return this.getAll();
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(this.sessions, null, 2), 'utf-8');
  }
}
