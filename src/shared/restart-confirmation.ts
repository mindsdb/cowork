// A restart that stops the sidecar ends every running turn, and a
// restart that quits desktop main also ends the shell in each of the user's
// terminal tabs. Before main does either on a user's click, it reports what is
// running and lets the renderer ask. This is the shape of that report and the
// copy the renderer shows for it. Shared so the main-process handlers and the
// renderer guard agree on one contract.

import { sourceTranslator, type Translate } from './i18n/translate';
import appSource from './i18n/locales/en/app.json';

/* The copy lives in the `app` catalog under `restartConfirm`. The renderer passes its
   `app` translator; without one the copy is English. */
const english: Translate = sourceTranslator(appSource);

export interface RestartConfirmation {
  confirm: true;
  /** Running tasks, or null when the sidecar did not answer in time. */
  runningTasks: number | null;
  /** The user's terminal tabs that run a command. Of the restarts that ask,
   *  only the shell install quits desktop main and ends their shells, so only
   *  it counts them. A report without it, from another restart or from a
   *  shell older than this count, means none. */
  terminalJobs?: number;
}

/** `'stale'`: the clicked action was no longer offered and nothing ran. Old
 *  shells only ever return the boolean. */
export type RestartRequestResult = boolean | RestartConfirmation | 'stale';

export function needsRestartConfirmation(result: unknown): result is RestartConfirmation {
  return typeof result === 'object' && result !== null && (result as { confirm?: unknown }).confirm === true;
}

export interface RestartConfirmationCopy {
  title: string;
  /** The dialog's paragraphs, in order. */
  body: string[];
  confirmLabel: string;
  cancelLabel: string;
}

/** The dialog copy. One running task or terminal tab is named in the
 *  singular; an unknown task count says so instead of guessing. Terminal tabs
 *  that run a command add a paragraph, and when no task runs, that paragraph
 *  is the whole question. With a known task count it comes before the tasks'
 *  paragraph, so the tasks' advice to restart later comes last. */
export function restartConfirmationCopy(
  report: Pick<RestartConfirmation, 'runningTasks' | 'terminalJobs'>,
  t: Translate = english,
): RestartConfirmationCopy {
  const confirmLabel = t('restartConfirm.confirm');
  const cancelLabel = t('restartConfirm.cancel');
  const terminalJobs = report.terminalJobs ?? 0;
  const terminals = terminalJobs > 0 ? [t('restartConfirm.terminalJobs', { count: terminalJobs })] : [];
  if (report.runningTasks === null) {
    return {
      title: t('restartConfirm.unknownTitle'),
      body: [t('restartConfirm.unknownBody'), ...terminals],
      confirmLabel,
      cancelLabel,
    };
  }
  if (report.runningTasks === 0) {
    return {
      title: t('restartConfirm.terminalJobsTitle'),
      body: terminals,
      confirmLabel,
      cancelLabel,
    };
  }
  return {
    title: t('restartConfirm.title', { count: report.runningTasks }),
    body: [...terminals, t('restartConfirm.body')],
    confirmLabel,
    cancelLabel,
  };
}
