import type { LibraryThread, ReplyResult } from './threadModel';

export interface PendingReply {
  thread: LibraryThread;
  to: LibraryThread['to'];
  explicit: boolean;
  text: string;
  version: number;
  line: number;
  id: string;
}

interface ReplyDraft {
  text: string;
  choice?: { to: LibraryThread['to']; sentAt?: number };
  sentInitial?: boolean;
  pending?: PendingReply;
  result?: ReplyResult;
  sending?: boolean;
}

const EMPTY: ReplyDraft = { text: '' };

/* Each reader owns its drafts. A thread moving to a different margin group
   remounts the card, while its draft and any outstanding receipt stay here. */
export class ThreadDrafts {
  private readonly values = new Map<string, ReplyDraft>();
  private readonly changes = new EventTarget();

  read(id: string): ReplyDraft { return this.values.get(id) ?? EMPTY; }

  subscribe(id: string, listener: () => void): () => void {
    this.changes.addEventListener(id, listener);
    return () => this.changes.removeEventListener(id, listener);
  }

  update(id: string, change: Partial<ReplyDraft>): void {
    this.values.set(id, { ...this.read(id), ...change });
    this.changes.dispatchEvent(new Event(id));
  }
}
