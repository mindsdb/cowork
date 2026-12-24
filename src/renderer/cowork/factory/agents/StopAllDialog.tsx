/*
 * Pause all's dialog on the Agents list. Its first button, Pause all, has each
 * working agent write a note on where it is, then pause, and the coordinator
 * too. Stop ends every agent at once, without the notes, as its hover caption
 * says, so it is the danger button and never takes the first focus. Cancel
 * changes nothing. One request runs at a time: an accepted one closes the
 * dialog, and one desktop main refuses keeps it open with a line that says
 * which failed.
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
  const [failed, setFailed] = useState<StopAllRequest | null>(null);
  /* A second click before the first answer sends nothing. */
  const inFlight = useRef(false);
  /* Pause all takes the first focus. */
  const pauseAll = useRef<HTMLButtonElement>(null);

  async function send(request: StopAllRequest) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(request);
    setFailed(null);
    let accepted: boolean;
    try {
      accepted = request === 'stop_all' ? await factoryLaunch.stopAll() : await factoryLaunch.stopAllNow();
    } catch {
      accepted = false;
    }
    inFlight.current = false;
    setSending(null);
    if (accepted) onClose();
    else setFailed(request);
  }

  const busy = sending !== null;
  return <Modal open size="sm" width="min(460px, 92vw)" labelledBy={titleId} dismissible={!busy} onClose={onClose} initialFocus={pauseAll}>
    <ModalHeader id={titleId} title={t('stopAll.title')} onClose={onClose} />
    <ModalBody>
      <div className="grid gap-3">
        <div className="s-body">{t('stopAll.body')}</div>
        {failed && <Alert variant="danger" role="alert">{t(failed === 'stop_all' ? 'stopAll.failed' : 'stopAll.stopFailed')}</Alert>}
      </div>
    </ModalBody>
    <ModalFooter cancel={<Button variant="subtle" disabled={busy} onClick={onClose}>{shell('common.cancel')}</Button>}>
      <span id={captionId} className="sr-only">{t('stopAll.stopNowCaption')}</span>
      <Tooltip content={t('stopAll.stopNowCaption')}>
        <Button variant="danger" aria-describedby={captionId} disabled={busy} onClick={() => { void send('stop_all_now'); }}>
          {factoryT('stop.actions.stop_now')}
        </Button>
      </Tooltip>
      <Button ref={pauseAll} disabled={busy} onClick={() => { void send('stop_all'); }}>
        {t('stopAll.action')}
      </Button>
    </ModalFooter>
  </Modal>;
}
