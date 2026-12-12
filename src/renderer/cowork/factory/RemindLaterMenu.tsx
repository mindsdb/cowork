import { useId, useRef, useState } from 'react';
import { currentLocale, useTranslation } from '../../lib/i18n';
import Button from '../components/ui/Button';
import { Field } from '../components/ui/Field';
import { Input } from '../components/ui/Input';
import Menu, { type MenuItem } from '../components/ui/Menu';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../components/ui/Modal';
import { useNow } from './inbox/useNow';
import { customRemindTime, remindTime, remindTimeHint, type RemindPreset } from './remindTimes';

export { libraryRemindTimes } from './remindTimes';

interface RemindLaterMenuProps {
  choices: readonly RemindPreset[];
  anchor: HTMLElement | null;
  onPick: (until: Date) => void;
  onClose: () => void;
}

export function RemindLaterMenu({ choices, anchor, onPick, onClose }: RemindLaterMenuProps) {
  const { t } = useTranslation('factoryLibrary');
  const [custom, setCustom] = useState(false);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const now = useNow(1000);
  const titleId = useId();
  const dateInput = useRef<HTMLInputElement>(null);

  function close() {
    anchor?.focus({ preventScroll: true });
    onClose();
  }

  if (custom) {
    const until = customRemindTime(date, time, now);
    return <Modal open size="sm" labelledBy={titleId} onClose={close} initialFocus={dateInput} finalFocus={() => anchor}>
      <ModalHeader id={titleId} title={t('reminderMenu.custom')} onClose={close} />
      <form onSubmit={event => {
        event.preventDefault();
        const future = customRemindTime(date, time, Date.now());
        if (future) onPick(future);
      }}>
        <ModalBody><div className="grid grid-cols-2 gap-3">
          <Field label={t('reminderMenu.date')}><Input ref={dateInput} type="date" value={date} onChange={setDate} /></Field>
          <Field label={t('reminderMenu.time')} error={date && time && !until ? t('reminderMenu.future') : undefined}>
            <Input type="time" value={time} onChange={setTime} />
          </Field>
        </div></ModalBody>
        <ModalFooter cancel={<Button variant="subtle" onClick={close}>{t('file.cancel')}</Button>}>
          <Button type="submit" variant="primary" disabled={!until}>{t('reminderMenu.submit')}</Button>
        </ModalFooter>
      </form>
    </Modal>;
  }

  const items: MenuItem[] = [];
  for (const preset of choices) {
    const until = remindTime(preset, new Date(now));
    if (!until) continue;
    items.push({
      id: preset, label: t(`reminderMenu.${preset}`), hint: remindTimeHint(preset, until, currentLocale()),
      keepOpen: true, onClick: () => { if (until.getTime() > Date.now()) onPick(until); },
    });
  }
  if (items.length) items.push({ divider: true });
  items.push({ id: 'custom', label: t('reminderMenu.custom'), keepOpen: true, onClick: () => setCustom(true) });
  return <Menu open anchor={anchor} align="end" width={260} ariaLabel={t('reminders.action')} items={items} onClose={close} />;
}
