import { useCallback, useSyncExternalStore } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import { limitThreadText, type LibraryThread, type ReaderThreads, type ReplyResult } from './threadModel';
import type { ThreadDrafts } from './threadDrafts';

interface ThreadComposerProps {
  thread: LibraryThread;
  actions: ReaderThreads;
  version: number;
  line: number;
  disabled: boolean;
  drafts: ThreadDrafts;
  run: (action: () => Promise<boolean>) => Promise<boolean>;
}

/* The alert for each reply that didn't go. */
const REPLY_ALERTS: Record<Exclude<ReplyResult, 'accepted'>, string> = {
  page_clash: 'factory:tray.failures.pageClash',
  page_newer: 'factory:tray.failures.pageNewer',
  page_unsaved: 'factory:tray.failures.pageUnsaved',
  unknown: 'margin.replyUnknown',
  rejected: 'margin.replyRejected',
  returned: 'margin.replyRejected',
  not_started: 'margin.coordinatorNotStarted',
  starting: 'margin.coordinatorStarting',
  replacing: 'margin.coordinatorReplacing',
};

/* The recipient belongs to one thread. An explicit pick wins until the reply
   is sent, then the sidecar supplies that thread's next recipient. */
export function ThreadComposer({ thread, actions, version, line, disabled, drafts, run }: ThreadComposerProps) {
  const { t } = useTranslation('factoryLibrary');
  const id = thread.thread_id;
  const subscribe = useCallback((listener: () => void) => drafts.subscribe(id, listener), [drafts, id]);
  const draft = useSyncExternalStore(subscribe, () => drafts.read(id));
  const { choice, pending, sentInitial } = draft;
  const returned = pending && thread.returned?.some(item => item.request_id === pending.id);
  /* The first explicit Reply can send the saved comment itself. Its
     words are visible in the card and in the empty field. */
  const initial = !sentInitial && !thread.send_ids.length && thread.entries.length === 1 && thread.entries[0].author === 'user'
    ? thread.entries[0].text : '';
  const text = draft.text.trim() || initial;
  const retry = draft.result === 'unknown' && !returned && pending?.text === text ? pending : undefined;
  // Keep the selected recipient while a successful send refreshes the list.
  // Retrying the same words also preserves the original recipient.
  const to = choice && (choice.sentAt === undefined || choice.sentAt === thread.revision)
    ? choice.to : retry?.to ?? thread.to;
  const { writerName, coordinatorName, coordinatorOff, coordinatorReplacing, startingCoordinator } = actions;
  const startsCoordinator = to === 'coordinator' && coordinatorOff;
  const replacing = to === 'coordinator' && coordinatorReplacing;
  const recipient = to === 'writer' ? writerName : coordinatorName;
  const held = disabled || Boolean(draft.sending);
  const canReply = !held && !replacing && Boolean(recipient && text);
  async function reply() {
    if (!canReply || drafts.read(id).sending) return;
    /* A receipt can be lost after the sidecar accepted the reply. An
       identical retry needs that same revision and page, even after a
       refresh. A confirmed return starts a new send. */
    const explicit = choice !== undefined && choice.sentAt === undefined;
    const request = retry && retry.to === to
      ? retry : { thread, to, explicit, text, version, line, id: crypto.randomUUID() };
    await run(async () => {
      drafts.update(id, { sending: true });
      const result: ReplyResult = await actions.reply(request.thread, request.to, request.text, request.version,
        request.line, request.id, request.explicit).catch(() => 'unknown' as const);
      const accepted = result === 'accepted';
      drafts.update(id, {
        text: accepted ? '' : text,
        pending: result === 'unknown' || result === 'returned' ? request : undefined,
        choice: accepted ? { to, sentAt: request.thread.revision } : choice,
        sending: false, sentInitial: sentInitial || accepted, result,
      });
      return accepted;
    });
  }
  return <div className="library-thread-composer">
    {draft.result && draft.result !== 'accepted' && !returned && (draft.result !== 'unknown' || retry?.to === to)
      && !(draft.result === 'replacing' && replacing) &&
      <p role="alert" className="m-0 text-danger">{t(REPLY_ALERTS[draft.result])}</p>}
    <textarea rows={1} aria-label={t('margin.reply')}
      placeholder={initial || t('margin.reply')} value={draft.text} readOnly={held}
      onChange={event => drafts.update(id, { text: limitThreadText(event.target.value) })} />
    <div className="library-thread-to">
      <span>{t('margin.to')}</span>
      <Select value={to} ariaLabel={t('margin.to')} variant="quiet" minWidth={0} disabled={held}
        options={[
          ...(writerName || to === 'writer' ? [{ value: 'writer', disabled: !writerName,
            label: writerName ? t('margin.writer', { agent: writerName }) : t('trayDelivery.unavailable') }] : []),
          { value: 'coordinator', disabled: !coordinatorName, label: coordinatorName || t('writers.coordinator') },
        ]}
        onValueChange={value => {
          if (value === 'writer' || value === 'coordinator') drafts.update(id, { choice: { to: value } });
        }} />
    </div>
    {!recipient && <p className="m-0">{t(to === 'writer' ? 'trayDelivery.unavailable' : 'trayDelivery.missing')}</p>}
    {recipient && startsCoordinator && <p role="status" className="m-0 text-warning-text">{t('margin.coordinatorOff')}</p>}
    {recipient && replacing && <p role="status" className="m-0 text-warning-text">{t('margin.coordinatorReplacing')}</p>}
    <Button variant="primary" className="justify-self-end" size="xs" disabled={!canReply} onClick={reply}>
      {t(draft.sending && startingCoordinator && to === 'coordinator' ? 'pageView.startingCoordinator'
        : startsCoordinator ? 'margin.startCoordinatorAndReply' : 'margin.reply')}
    </Button>
  </div>;
}
