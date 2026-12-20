/*
 * What a person can do after the backend would not open its local data
 * store: where the data file is, what each action does, and the actions.
 * The reason itself is backendFailureCopy's, which each surface that shows
 * this panel prints above it.
 *
 * The actions run in the main process, which decides from its own record
 * whether each is allowed. A shell without them (host.canRecoverDataStore)
 * gets the data file and a line that says to install the latest app, and no
 * buttons. Used at sign-in, in the backend help modal and in Settings.
 */

import { useId, useState } from 'react';
import { Alert } from './ui/Alert';
import Button from './ui/Button';
import { host } from '../../platform/host';
import { useTranslation } from '../../lib/i18n';
import {
  dataStoreActions,
  type DataStoreAction,
  type DataStoreStartFreshRefusal,
} from '../../../shared/data-store-recovery';
import type { DataStoreRefusal } from '../../../shared/server-launch';

export interface DataStoreFailurePanelProps {
  /** Why the backend refused the store; picks the actions. */
  refusal: DataStoreRefusal;
  /** The data file's path, or null on a shell that does not report it. */
  storePath: string | null;
  /** The surface is busy with the server, so no action may start. */
  disabled?: boolean;
  /** An action brought a server up. */
  onStarted: () => void | Promise<void>;
  /** An action ended with no server up and nothing more to say here: the
   *  surface reads the diagnostics again. */
  onSettled?: () => void | Promise<void>;
}

/* What a failed action shows: a sentence, and the operating system's or the
   start's own text under it when there is one. */
interface ActionError {
  readonly message: string;
  readonly detail?: string;
}

/* The message key of each reason "Back up and start fresh" can refuse with. */
const START_FRESH_ERROR_KEYS: Record<DataStoreStartFreshRefusal, string> = {
  'not-a-data-store-failure': 'dataStore.error.notApplicable',
  'server-active': 'dataStore.error.serverActive',
  'no-store-file': 'dataStore.error.storeMissing',
  'store-missing': 'dataStore.error.storeMissing',
  'not-regular-file': 'dataStore.error.unsafeFile',
  'not-owned': 'dataStore.error.unsafeFile',
  'target-exists': 'dataStore.error.targetExists',
  'inspect-failed': 'dataStore.error.moveFailed',
  'rename-failed': 'dataStore.error.moveFailed',
  'rename-incomplete': 'dataStore.error.moveIncomplete',
  'start-failed': 'dataStore.error.startFailed',
};

export default function DataStoreFailurePanel({
  refusal,
  storePath,
  disabled = false,
  onStarted,
  onSettled,
}: DataStoreFailurePanelProps) {
  const { t } = useTranslation('app');
  const [running, setRunning] = useState<DataStoreAction | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const id = useId();
  const canAct = host.canRecoverDataStore();
  const actions = canAct ? dataStoreActions(refusal) : [];

  /* Whether the action brought a server up. A failure sets the error. */
  const runStartFresh = async (): Promise<'started' | 'failed' | 'failed-after-move'> => {
    const result = await host.dataStoreStartFresh();
    if (result.ok) return 'started';
    setError({
      message: t(START_FRESH_ERROR_KEYS[result.reason], { file: result.setAside ?? '' }),
      detail: result.detail,
    });
    return result.reason === 'start-failed' ? 'failed-after-move' : 'failed';
  };

  const runUpgrade = async (): Promise<'started' | 'failed'> => {
    const result = await host.dataStoreUpgrade();
    if (result.running) return 'started';
    setError({ message: t('dataStore.error.upgradeFailed'), detail: result.error });
    return 'failed';
  };

  /* Every button is disabled while an action runs or the surface is busy, and
     main refuses a second request on its own, so nothing is checked here. */
  const run = async (action: DataStoreAction) => {
    setRunning(action);
    setError(null);
    try {
      if (action === 'quit') {
        await host.quitApp();
        return;
      }
      const outcome = action === 'start-fresh' ? await runStartFresh() : await runUpgrade();
      if (outcome === 'started') await onStarted();
      /* After a move, the line that names the set-aside file stays on screen:
         a new reading would replace this panel with the next failure. */
      else if (outcome === 'failed') await onSettled?.();
    } catch (cause) {
      setError({ message: t('dataStore.error.unexpected'), detail: cause instanceof Error ? cause.message : undefined });
    } finally {
      setRunning(null);
    }
  };

  const blocked = disabled || running !== null;
  const label: Record<DataStoreAction, string> = {
    'start-fresh': running === 'start-fresh' ? t('dataStore.actions.startingFresh') : t('dataStore.actions.startFresh'),
    upgrade: running === 'upgrade' ? t('dataStore.actions.upgrading') : t('dataStore.actions.upgrade'),
    quit: t('dataStore.actions.quit'),
  };
  const note: Partial<Record<DataStoreAction, string>> = {
    'start-fresh': t('dataStore.startFreshNote'),
    upgrade: t('dataStore.upgradeNote'),
  };

  return (
    <section
      aria-labelledby={`${id}-heading`}
      data-testid="data-store-failure-panel"
      className="flex min-w-0 flex-col gap-3 text-left text-[13px] leading-[1.5] text-ink-2"
    >
      <div id={`${id}-heading`} className="section-label">{t('dataStore.heading')}</div>

      <div className="min-w-0">
        <div className="text-ink-3">{t('dataStore.file')}</div>
        {storePath ? (
          <code className="block select-text break-all font-[family-name:var(--font-mono)] text-[12px] text-ink">{storePath}</code>
        ) : (
          <div className="break-words text-ink">{t('dataStore.fileUnknown')}</div>
        )}
      </div>

      {canAct ? (
        <>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {actions.filter((action) => note[action]).map((action) => (
              <li key={action} id={`${id}-${action}`} className="break-words">{note[action]}</li>
            ))}
          </ul>
          <div role="group" aria-labelledby={`${id}-heading`} className="flex flex-wrap items-center gap-2">
            {actions.map((action) => (
              <Button
                key={action}
                variant={action === 'quit' ? 'subtle' : 'default'}
                disabled={blocked}
                aria-describedby={note[action] ? `${id}-${action}` : undefined}
                onClick={() => run(action)}
              >
                {label[action]}
              </Button>
            ))}
          </div>
        </>
      ) : (
        <div className="break-words">{t('dataStore.noActions')}</div>
      )}

      {error && (
        <Alert variant="danger" className="break-words">
          <div>{error.message}</div>
          {error.detail && (
            <div className="mt-1 break-words font-[family-name:var(--font-mono)] text-[12px] text-ink-3">{error.detail}</div>
          )}
        </Alert>
      )}
    </section>
  );
}
