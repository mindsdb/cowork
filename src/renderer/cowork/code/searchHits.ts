import type { CodingSession } from './api';
import { repositoryLabel } from './presentation';

export interface CodeTaskHit {
  type: 'code-task';
  id: string;
  title: string;
  subtitle: string;
  archived: boolean;
}

// Cmd+K's Code tasks. The server's search knows only Cowork, and the window
// already holds every Code task, so they're matched here: on the title or
// the project, current work before archived, each newest first.
export function codeTaskHits(
  sessions: CodingSession[],
  query: string,
  { untitled, archivedLabel, limit = 8 }: { untitled: string; archivedLabel: string; limit?: number },
): CodeTaskHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return sessions
    .filter((s) => `${s.title || ''}\n${repositoryLabel(s)}`.toLowerCase().includes(q))
    .sort((a, b) => Number(Boolean(a.archived)) - Number(Boolean(b.archived))
      || Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .slice(0, limit)
    .map((s) => ({
      type: 'code-task',
      id: s.id,
      title: s.title || untitled,
      subtitle: s.archived ? `${repositoryLabel(s)} · ${archivedLabel}` : repositoryLabel(s),
      archived: Boolean(s.archived),
    }));
}
