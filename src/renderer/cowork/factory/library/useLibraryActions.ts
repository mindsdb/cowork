import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { useToastManager } from '../../components/ui/Toast';
import type { LibraryRequests } from './libraryRequests';
import { createPageOperation, type PageOperation } from './pageActionQueue';
import type { PageAction, PageSummary } from './pages';

const toastMessages = {
  mark_read: 'bulk.markedRead',
  remind: 'bulk.reminded',
  trash: 'bulk.archived',
} as const;

export function useLibraryActions(
  requests: LibraryRequests, projectId: string | null, epoch: number | undefined,
  invalidate: () => void, onUndone: (pageIds: string[]) => void,
  onChooseTime: (pages: readonly PageSummary[], signal: AbortSignal) => boolean | Promise<boolean>,
  view?: string | object | null,
) {
  const toasts = useToastManager();
  const { t } = useTranslation('factoryLibrary');
  const queue = requests.actions;
  const { busy, failures } = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const choosing = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => choosing.current?.abort(), [requests, projectId, epoch, view]);

  useLayoutEffect(() => {
    requests.observeEpoch(epoch);
  }, [requests, epoch]);

  useLayoutEffect(() => {
    return queue.onChange((project, undone) => {
      if (project !== projectId) return;
      if (undone) onUndone(undone);
      invalidate();
    });
  }, [queue, projectId, invalidate, onUndone]);

  async function execute(operation: PageOperation) {
    const signal = queue.signal;
    const result = await queue.execute(operation);
    if (!result || signal.aborted || !operation.body || operation.body.action === 'remind_now') return;
    const count = result.changed_page_ids.length;
    const title = t(toastMessages[operation.body.action], { count });
    const undoLabel = t('archived.undo');
    const undo = { id: result.action_id, project: operation.project, sourceProject: operation.sourceProject, expiresAt: operation.expiresAt };
    const close = () => toasts.close(toast);
    const toast = toasts.add({
      onRemove: () => signal.removeEventListener('abort', close),
      title, timeout: 10_000,
      ...(count > 0 && { actionProps: {
        children: undoLabel,
        'aria-label': undoLabel + ' · ' + title,
        onClick: () => {
          if (signal.aborted) return;
          close();
          void execute(undo);
        },
      } }),
    });
    signal.addEventListener('abort', close, { once: true });
  }

  function run(action: PageAction, pages: readonly PageSummary[], until?: Date) {
    if (!pages.length) return;
    void execute(createPageOperation(action, pages, projectId, until));
  }

  async function chooseAgain(operation: PageOperation) {
    if (!operation.body) return;
    choosing.current?.abort();
    const controller = new AbortController();
    choosing.current = controller;
    const signal = AbortSignal.any([controller.signal, queue.signal]);
    try {
      const found = await onChooseTime(operation.pages, signal);
      if (!signal.aborted) queue.setFailure(operation, found ? undefined : 'selection');
    } catch {
      if (!signal.aborted) queue.setFailure(operation, 'chooseTimeLoadFailed');
      controller.abort();
    }
  }

  const projectFailures = failures.filter(({ operation }) => operation.sourceProject === projectId || operation.project === projectId);
  const errors = projectFailures.map(({ operation, reason }) => {
    const id = operation.id;
    const message = t(operation.body ? 'bulk.failed' : 'bulk.undoFailed');
    if (reason === 'retry') return { id, message, retryLabel: t('retry'), retry: () => { void execute(operation); } };
    if (reason === 'chooseTime' || reason === 'chooseTimeLoadFailed') {
      return {
        id, message: t(reason === 'chooseTime' ? 'bulk.reminderExpired' : 'reader.pageLoadFailed'),
        retryLabel: t('bulk.chooseNewTime'), retry: () => { void chooseAgain(operation); },
      };
    }
    let terminalMessage = message;
    if (reason === 'expired') terminalMessage = t('bulk.retryExpired');
    if (reason === 'selection') terminalMessage = t('bulk.selectionChanged');
    return { id, message: terminalMessage, retryLabel: t('shell:ui.toast.dismiss'), retry: () => queue.setFailure(operation) };
  });
  return { run, busy, errors };
}
