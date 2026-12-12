/*
 * Stop all's dialog on the Agents list. Its main button, Stop all, has each
 * agent write a note on where it is, then stop, and the coordinator stops
 * too. Stop now stops every agent right away, without the notes, as its
 * hover caption says. Cancel stops nothing. One request runs at a time: an
 * accepted one closes the dialog, and one desktop main refuses keeps it open
 * with a failure line.
 */
import { useId, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { Tooltip } from '../../components/ui/Tooltip';

type StopAllRequest = 'stop_all' | 'stop_all_now';

export interface StopAllDialogProps {
  /* Cancel, the X and Escape, and an accepted request, all close it. */
  onClose: () => void;
}

/* Shown while mounted. */
export function StopAllDialog({ onClose }: StopAllDialogProps) {
  const { t } = useTranslation('factoryAgents');
  const { t: factoryT } = useTranslation('factory');
  const { t: shell } = useTranslation('shell');
  const titleId = useId();
  const captionId = useId();
  const [sending, setSending] = useState<StopAllRequest | null>(null);
  const [failed, setFailed] = useState(false);
  /* A second click before the first answer sends nothing. */
  const inFlight = useRef(false);
  /* Stop all, the main button, takes the first focus. */
  const stopAll = useRef<HTMLButtonElement>(null);

  async function send(request: StopAllRequest) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(request);
    setFailed(false);
    let accepted: boolean;
    try {
      accepted = request === 'stop_all' ? await factoryLaunch.stopAll() : await factoryLaunch.stopAllNow();
    } catch {
      accepted = false;
    }
    inFlight.current = false;
    setSending(null);
    if (accepted) onClose();
    else setFailed(true);
  }

  const busy = sending !== null;
  return <Modal open size="sm" width="min(460px, 92vw)" labelledBy={titleId} dismissible={!busy} onClose={onClose} initialFocus={stopAll}>
    <ModalHeader id={titleId} title={t('stopAll.title')} onClose={onClose} />
    <ModalBody>
      <div className="grid gap-3">
        <div className="s-body">{t('stopAll.body')}</div>
        {failed && <Alert variant="danger" role="alert">{t('stopAll.failed')}</Alert>}
      </div>
    </ModalBody>
    <ModalFooter cancel={<Button variant="subtle" disabled={busy} onClick={onClose}>{shell('common.cancel')}</Button>}>
      <span id={captionId} className="sr-only">{t('stopAll.stopNowCaption')}</span>
      <Tooltip content={t('stopAll.stopNowCaption')}>
        <Button aria-describedby={captionId} disabled={busy} onClick={() => { void send('stop_all_now'); }}>
          {factoryT('stop.actions.stop_now')}
        </Button>
      </Tooltip>
      {/* The board draws Stop all in red outline, Cowork's danger button. */}
      <Button ref={stopAll} variant="danger" disabled={busy} onClick={() => { void send('stop_all'); }}>
        {t('stopAll.action')}
      </Button>
    </ModalFooter>
  </Modal>;
}
