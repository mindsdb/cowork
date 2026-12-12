import { useRef, type ReactNode, type RefObject } from 'react';
import { SERVER_REFUSAL_PREFIX } from '../../../shared/server-launch';
import { useTranslation } from '../../lib/i18n';
import Button from '../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../components/ui/Modal';
import Spinner from '../components/ui/Spinner';

/*
 * The two screens desktop main's start guard raises over the whole window
 * (src/main/factory/restore-guard.ts). Neither can be dismissed: the app has no
 * working service behind them, so the way out is one of their buttons.
 */

const TITLE_ID = 'factory-start-title';

interface FactoryStartAlertProps {
  title: string;
  children: ReactNode;
  actions: ReactNode;
  /* The button that holds focus when the screen opens. */
  initialFocus: RefObject<HTMLButtonElement | null>;
}

function FactoryStartAlert({ title, children, actions, initialFocus }: FactoryStartAlertProps) {
  return (
    <Modal open size="sm" layer="system" labelledBy={TITLE_ID} dismissible={false} initialFocus={initialFocus}>
      {/* ModalHeader keeps a title to one line, and these titles run long in
          some locales, so the title wraps instead. */}
      <ModalHeader id={TITLE_ID} title={<span className="whitespace-normal">{title}</span>} />
      <ModalBody>
        <div className="grid gap-3">{children}</div>
      </ModalBody>
      <ModalFooter>{actions}</ModalFooter>
    </Modal>
  );
}

export interface BuildCouldNotStartScreenProps {
  /* The start's failure text, as desktop main reported it. */
  exitMessage: string;
  /* Try again is in flight. */
  retrying: boolean;
  onShowLog: () => void;
  onQuit: () => void;
  onTryAgain: () => void;
}

/* The start failed, and desktop main wrote the backup back over the database. */
export function BuildCouldNotStartScreen({ exitMessage, retrying, onShowLog, onQuit, onTryAgain }: BuildCouldNotStartScreenProps) {
  const { t } = useTranslation('factory');
  const { t: tApp } = useTranslation('app');
  /* The prefix marks the sidecar's refusal line for desktop main; the dev
     reads the line without it. */
  const shownExitMessage = exitMessage.replaceAll(SERVER_REFUSAL_PREFIX, '');
  const tryAgain = useRef<HTMLButtonElement>(null);
  return (
    <FactoryStartAlert
      title={t('start.couldNotStartTitle')}
      initialFocus={tryAgain}
      actions={(
        <>
          <Button onClick={onShowLog}>{t('start.showLog')}</Button>
          <Button onClick={onQuit}>{t('start.quit')}</Button>
          <Button ref={tryAgain} variant="primary" onClick={onTryAgain} disabled={retrying} aria-busy={retrying}>
            {retrying && <Spinner />}
            {tApp('shell.tryAgain')}
          </Button>
        </>
      )}
    >
      <p className="s-body m-0 [overflow-wrap:anywhere]">{t('start.serviceDidNotStart', { exitMessage: shownExitMessage })}</p>
      <p className="s-body m-0">{t('start.workIsSafe')}</p>
      <p className="s-body m-0">{t('start.ifItFailsAgain')}</p>
    </FactoryStartAlert>
  );
}

export interface NewerFactoryDataScreenProps {
  onQuit: () => void;
}

/* The sidecar refused data a newer factory build migrated; nothing was restored. */
export function NewerFactoryDataScreen({ onQuit }: NewerFactoryDataScreenProps) {
  const { t } = useTranslation('factory');
  const quit = useRef<HTMLButtonElement>(null);
  return (
    <FactoryStartAlert
      title={t('start.newerDataTitle')}
      initialFocus={quit}
      actions={<Button ref={quit} onClick={onQuit}>{t('start.quit')}</Button>}
    >
      <p className="s-body m-0">{t('start.newerDataBody')}</p>
    </FactoryStartAlert>
  );
}
