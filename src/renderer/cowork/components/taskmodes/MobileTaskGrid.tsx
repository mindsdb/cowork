import Button from '../ui/Button';
import { useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Ico from '../Icons';
import { Modal, ModalBody, ModalHeader } from '../ui/Modal';
import { TASK_MODES, type TaskMode } from './taskModes';

const featured = TASK_MODES.filter(({ id }) => ['slides', 'website', 'spreadsheet', 'wide-research'].includes(id));

type MobileTaskGridProps = { onPick: (mode: TaskMode) => void };

export default function MobileTaskGrid({ onPick }: MobileTaskGridProps) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const allActions = t('taskModes.allActions');

  function action(mode: TaskMode) {
    return (
      <Button variant="menu-item" key={mode.id} onClick={() => { setOpen(false); onPick(mode); }}>
        {Ico[mode.icon](20)}
        {mode.pillLabel}
      </Button>
    );
  }

  return (
    <section className="mobile-home-actions">
      <h1>{t('taskModes.startNew')}</h1>
      <div className="mobile-home-grid" role="group" aria-label={t('taskModes.pillsAriaLabel')}>
        {featured.map(action)}
      </div>
      <Button variant="subtle" size="xl" className="mobile-home-all" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {allActions} {Ico.chevronRight(14)}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} placement="bottom" width="100%" maxHeight="85dvh" ariaLabel={allActions}>
        <ModalHeader title={allActions} onClose={() => setOpen(false)} />
        <ModalBody padding="0 16px max(12px, env(safe-area-inset-bottom))">
          <div className="mobile-home-action-list">{TASK_MODES.map(action)}</div>
        </ModalBody>
      </Modal>
    </section>
  );
}
