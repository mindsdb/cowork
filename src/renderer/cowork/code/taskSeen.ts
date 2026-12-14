import { useCallback } from 'react';

import type { CodingSession } from './api';
import { changedSinceSeen, useSeenMarks, type SeenState } from '../hooks/useSeenMarks';


const SEEN_KEY = 'cowork:code-task-seen:v1';


/**
 * A finished task is unread until the user has had it open, visible, since
 * its last change. Only a finished build turn qualifies: running and
 * needs-you states already carry their own indicator, and a stop the user
 * asked for is not news.
 */
export function isUnreadTask(session: CodingSession, state: SeenState, selectedId: string | null): boolean {
  if (session.id === selectedId || session.archived) return false;
  if (session.status !== 'completed' || session.task_mode === 'plan') return false;
  return changedSinceSeen(state, session.id, session.updated_at);
}


export function useTaskSeen(sessions: CodingSession[], selectedId: string | null) {
  const selected = sessions.find((session) => session.id === selectedId);
  const { state } = useSeenMarks(SEEN_KEY, selectedId, selected?.updated_at);
  return useCallback((session: CodingSession) => isUnreadTask(session, state, selectedId), [selectedId, state]);
}
