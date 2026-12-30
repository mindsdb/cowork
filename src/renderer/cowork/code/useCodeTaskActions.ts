import { useRef, useState, useInsertionEffect } from 'react';
import i18n from '../../lib/i18n';
import {
  codingApi,
  type CreateCodeTaskInput,
  type CodingSession,
} from './api';
import { trackCodeTaskStarted, trackCodeTaskStartFailed } from '../lib/analytics';
import { markTaskStarted } from './startedTasks';


const CONTROL_TIMEOUT_MS = 20_000;


function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error ? reason.message : fallback;
}


function tx(key: string, values?: Record<string, unknown>): string {
  return i18n.t(key, { ns: 'code', ...values });
}


export function withControlTimeout<Result>(request: Promise<Result>, message: string): Promise<Result> {
  return new Promise<Result>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), CONTROL_TIMEOUT_MS);
    request.then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
}


export function useCodeTaskActions({
  selectedId,
  newTask = false,
  session,
  sessions,
  refresh,
  loadSessions,
  onSessionsChange,
  onSelectionChange,
}: {
  selectedId: string | null;
  /** The new-task panel is showing. The last task stays selected behind it. */
  newTask?: boolean;
  session: CodingSession | null;
  sessions: CodingSession[];
  refresh: () => Promise<void>;
  loadSessions: (preferId?: string) => Promise<CodingSession[]>;
  onSessionsChange: (sessions: CodingSession[]) => void;
  onSelectionChange: (sessionId: string | null, newTask?: boolean) => void;
}) {
  const [error, setError] = useState('');
  // Count pending actions per task ('' is the new-task panel), so a slow
  // action on one task leaves the other tasks and the panel usable. Counting
  // also lets actions overlap: an approval is allowed while a steer is still
  // in flight.
  const [pendingByTask, setPendingByTask] = useState<Record<string, number>>({});
  const busy = (pendingByTask[(newTask ? null : selectedId) ?? ''] ?? 0) > 0;
  const beginAction = (taskId: string | null) => {
    const key = taskId ?? '';
    setPendingByTask(current => ({ ...current, [key]: (current[key] ?? 0) + 1 }));
    return () => setPendingByTask(current => {
      const { [key]: count = 0, ...rest } = current;
      return count > 1 ? { ...rest, [key]: count - 1 } : rest;
    });
  };
  const selectedIdRef = useRef(selectedId);
  const sessionsRef = useRef(sessions);
  const onSessionsChangeRef = useRef(onSessionsChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  useInsertionEffect(() => {
    selectedIdRef.current = selectedId;
    sessionsRef.current = sessions;
    onSessionsChangeRef.current = onSessionsChange;
    onSelectionChangeRef.current = onSelectionChange;
  });

  const reconcile = async (
    action: () => Promise<unknown>,
    completedMessage: string,
    stillRelevant: () => boolean = () => true,
  ): Promise<boolean> => {
    try {
      await action();
      return true;
    } catch (reason) {
      if (stillRelevant()) {
        setError(tx('taskActions.refreshFailed', { completed: completedMessage, reason: errorMessage(reason, tx('taskActions.tryAgainShortly')) }));
      }
      return false;
    }
  };

  const execute = async <Result,>(
    action: () => Promise<Result>,
    refreshList = false,
    rethrow = false,
  ): Promise<Result | undefined> => {
    const actionSessionId = selectedId;
    const endAction = beginAction(actionSessionId);
    setError('');
    try {
      let result: Result;
      try {
        result = await action();
      } catch (reason) {
        if (selectedIdRef.current === actionSessionId) {
          setError(errorMessage(reason, tx('taskActions.operationFailed')));
        }
        if (rethrow) throw reason;
        return undefined;
      }

      await reconcile(
        refresh,
        tx('taskActions.completed.operation'),
        () => selectedIdRef.current === actionSessionId,
      );
      if (refreshList) {
        await reconcile(
          () => loadSessions(selectedIdRef.current === actionSessionId ? actionSessionId || undefined : undefined),
          tx('taskActions.completed.operation'),
          () => selectedIdRef.current === actionSessionId,
        );
      }
      return result;
    } finally {
      endAction();
    }
  };

  const run = async (
    action: () => Promise<unknown>,
    refreshList = false,
    rethrow = false,
  ): Promise<void> => {
    await execute(action, refreshList, rethrow);
  };

  const create = async (input: CreateCodeTaskInput) => {
    const endAction = beginAction(null);
    setError('');
    try {
      const workspace = input.projectId
        ? { project_id: input.projectId }
        : { path: input.path, allow_direct_folder: true };
      const created = await codingApi.create({
        ...workspace,
        resource_ids: input.resourceIds,
        ...(input.repositorySetup ? { repository_setup: input.repositorySetup } : {}),
        computer_id: input.computerId,
        ...(input.workspaceMode ? { workspace_mode: input.workspaceMode } : {}),
        ...(input.workspaceMode && input.workspaceModeIsDefault ? { workspace_mode_is_default: true } : {}),
        prompt: input.prompt,
        engine_id: input.engineId,
        model: input.model,
        ...(input.reasoningEffort ? { reasoning_effort: input.reasoningEffort } : {}),
        permission_mode: input.permissionMode,
        ...(input.taskMode === 'plan' ? { task_mode: 'plan' as const } : {}),
        attachments: input.attachments,
        source_contexts: input.sourceContexts,
      });
      trackCodeTaskStarted(created, { origin: 'new', attachmentCount: input.attachments.length });
      markTaskStarted(created.id);
      // The new task opens from the list cache; without it the view shows
      // "Restoring task…" until the list or detail fetch returns.
      onSessionsChangeRef.current([created, ...sessionsRef.current.filter((item) => item.id !== created.id)]);
      onSelectionChangeRef.current(created.id, false);
      await reconcile(() => loadSessions(created.id), tx('taskActions.completed.started'));
    } catch (reason) {
      trackCodeTaskStartFailed('new', input, reason);
      setError(errorMessage(reason, tx('taskActions.errors.start')));
    } finally {
      endAction();
    }
  };

  const fork = async () => {
    if (!session) return;
    const endAction = beginAction(session.id);
    setError('');
    try {
      const forked = await codingApi.forkSession(session.id);
      trackCodeTaskStarted(forked, { origin: 'fork' });
      onSelectionChangeRef.current(forked.id, false);
      await reconcile(() => loadSessions(forked.id), tx('taskActions.completed.forked'));
    } catch (reason) {
      trackCodeTaskStartFailed('fork', null, reason);
      setError(errorMessage(reason, tx('taskActions.errors.fork')));
    } finally {
      endAction();
    }
  };

  const toggleArchive = async () => {
    if (!session) return;
    const archive = !session.archived;
    const endAction = beginAction(session.id);
    setError('');
    try {
      await codingApi.setArchived(session.id, archive);
      await reconcile(async () => {
        const items = await loadSessions();
        if (archive) {
          const next = items.find((item) => !item.archived && item.id !== session.id);
          onSelectionChangeRef.current(next?.id || null, !next);
        } else {
          onSelectionChangeRef.current(session.id, false);
          await refresh();
        }
      }, archive ? tx('taskActions.completed.archived') : tx('taskActions.completed.restored'));
    } catch (reason) {
      setError(errorMessage(reason, tx('taskActions.errors.update')));
    } finally {
      endAction();
    }
  };

  return { busy, error, setError, run, runResult: execute, create, fork, toggleArchive };
}
