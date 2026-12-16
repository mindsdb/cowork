import { useState } from 'react';
import { TRAY_NOTE_MAX_CHARS } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import type { LibraryThread, ReaderThreads } from './threadModel';

interface PendingReply {
  thread: LibraryThread;
  to: LibraryThread['to'];
  text: string;
  version: number;
  line: number;
  id: string;
}

interface ThreadComposerProps {
  thread: LibraryThread;
  actions: ReaderThreads;
  version: number;
  line: number;
  disabled: boolean;
  run: (action: () => Promise<boolean>) => Promise<boolean>;
}

/* The recipient belongs to one thread. An explicit pick wins until the reply
   is sent, then the sidecar supplies that thread's next recipient. */
export function ThreadComposer({ thread, actions, version, line, disabled, run }: ThreadComposerProps) {
  const { t } = useTranslation('factoryLibrary');
  const [draft, setDraft] = useState('');
  const [choice, setChoice] = useState<{ to: LibraryThread['to']; sentAt?: number } | null>(null);
  const [sentInitial, setSentInitial] = useState(false);
  const [pending, setPending] = useState<PendingReply | null>(null);
  const returned = pending && thread.returned?.some(item => item.request_id === pending.id);
  // A successful send increments the revision. Keep showing the selected
  // recipient while the list is refreshing, even if a prior read arrives.
  const to = choice && (choice.sentAt === undefined || choice.sentAt === thread.revision) ? choice.to : thread.to;
  const { writerName, coordinatorName } = actions;
  const recipient = to === 'writer' ? writerName : coordinatorName;
  /* The first explicit Reply can send the saved comment itself. Its
     words are visible in the card and in the empty field. */
  const initial = !sentInitial && !thread.send_ids.length && thread.entries.length === 1 && thread.entries[0].author === 'user'
    ? thread.entries[0].text : '';
  const text = draft.trim() || initial;
  const canReply = !disabled && Boolean(recipient && text);
  async function reply() {
    if (!canReply) return;
    /* A receipt can be lost after the sidecar accepted the reply. An
       identical retry needs that same revision and page, even after a
       refresh. A confirmed return starts a new send. */
    const request = pending && !returned && pending.text === text && pending.to === to
      ? pending : { thread, to, text, version, line, id: crypto.randomUUID() };
    const sent = await run(() => actions.reply(request.thread, to, text, request.version, request.line, request.id));
    setPending(sent ? null : request);
    setDraft(sent ? '' : text);
    setChoice(sent ? { to, sentAt: request.thread.revision } : { to });
    if (sent) setSentInitial(true);
  }
  return <div className="library-thread-composer">
    {pending && !returned && <p role="alert" className="m-0 text-danger">{t('margin.failed')}</p>}
    <textarea rows={1} maxLength={TRAY_NOTE_MAX_CHARS} aria-label={t('margin.reply')}
      placeholder={initial || t('margin.reply')} value={draft} readOnly={disabled}
      onChange={event => setDraft(event.target.value)} />
    <div className="library-thread-to">
      <span>{t('margin.to')}</span>
      <Select value={to} ariaLabel={t('margin.to')} variant="quiet" minWidth={0} disabled={disabled}
        options={[
          ...(writerName || to === 'writer' ? [{ value: 'writer', disabled: !writerName,
            label: writerName ? t('margin.writer', { agent: writerName }) : t('trayDelivery.unavailable') }] : []),
          { value: 'coordinator', disabled: !coordinatorName, label: coordinatorName || t('writers.coordinator') },
        ]}
        onValueChange={value => {
          if (value === 'writer' || value === 'coordinator') setChoice({ to: value });
        }} />
    </div>
    {!recipient && <p className="m-0">{t(to === 'writer' ? 'trayDelivery.unavailable' : 'trayDelivery.missing')}</p>}
    <Button variant="primary" className="justify-self-end" size="xs" disabled={!canReply} onClick={reply}>
      {t('margin.reply')}
    </Button>
  </div>;
}
