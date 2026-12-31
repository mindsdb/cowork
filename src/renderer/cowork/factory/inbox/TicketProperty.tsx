/* A skipped ticket reopens the signed draft. The preview names the account
   and team behind its revision. Only the explicit confirmation authorizes
   writing to Linear and sharing Findings with that destination. */
import { useEffect, useId, useRef, useState } from 'react';
import type { LinearTicketDraft, TicketCreated, TicketPreview } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { shortcutHint } from '../../components/ui/ActionBar';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { usesMacShortcuts } from '../../lib/shortcutLabel';
import { isRowKey } from '../asks/AskRow';
import { LinearTicketForm, linearTicketLimits } from '../asks/LinearWritePreview';
import { createWorkItemTicket, readTicketPreview, WorkItemRequestError } from '../workItems';
import type { InboxWorkItem } from './inboxModel';
import { ticketSource } from './workItemView';

function refusal(cause: unknown, loading: boolean) {
  const code = cause instanceof WorkItemRequestError ? cause.code : null;
  switch (code) {
    case 'linear_changed': return 'asks.linear.later.stale';
    case 'not_found':
    case 'not_allowed': return 'asks.linear.later.unavailable';
    case 'linear_connection_missing':
    case 'linear_team_missing':
    case 'connection_ambiguous':
    case 'linear_connection_unusable': return 'asks.linear.later.setup';
    case 'linear_text_refused': return 'asks.linear.refusals.linear_text_refused';
    default: return loading ? 'asks.linear.later.loadFailed' : 'asks.linear.later.failed';
  }
}

function ReviewTicket({ id, onCancel, onCreated }: {
  id: string;
  onCancel: () => void;
  onCreated: (result: TicketCreated) => void;
}) {
  const { t } = useTranslation('factory');
  const heading = useId();
  const mac = usesMacShortcuts();
  const shortcut = mac ? 'Meta+Enter' : 'Control+Enter';
  const [preview, setPreview] = useState<TicketPreview | null>(null);
  const [edited, setEdited] = useState<LinearTicketDraft | null>(null);
  const [error, setError] = useState<ReturnType<typeof refusal> | null>(null);
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    readTicketPreview(id, controller.signal).then(value => {
      if (!controller.signal.aborted) setPreview(value);
    }, cause => {
      if (!controller.signal.aborted) setError(refusal(cause, true));
    });
    return () => controller.abort();
  }, [id]);

  const draft = edited ?? preview?.card ?? null;
  const limits = linearTicketLimits(draft);
  const disabled = sending || !!error || !draft?.title.trim() || limits.titleTooLong || limits.descriptionTooLong;

  async function confirm() {
    if (disabled || !preview || !draft || pending.current) return;
    pending.current = true;
    setSending(true);
    let created: TicketCreated;
    try {
      created = await createWorkItemTicket(id, {
        revision: preview.revision, title: draft.title, description: draft.description, sync_findings: true,
      });
    } catch (cause) {
      pending.current = false;
      setSending(false);
      setError(refusal(cause, false));
      return;
    }
    onCreated(created);
  }

  return <Modal open size="md" width="min(486px, 94vw)" labelledBy={heading} dismissible={!sending} onClose={onCancel}>
    <ModalHeader id={heading} title={t('asks.linear.later.heading')} />
    <div role="presentation" className="factory-ticket-review contents" onKeyDown={event => {
      if (!isRowKey(event, mac)) return;
      event.preventDefault();
      event.stopPropagation();
      void confirm();
    }}>
      <ModalBody>
        <div className="factory-ticket-review__draft grid min-w-0 gap-2 break-words text-ink">
          {preview && draft ? <>
            <p className="factory-ticket-review__connection m-0">{t('asks.linear.later.connection', { connection: preview.connection })}</p>
            <LinearTicketForm write={preview.card} draft={draft} sending={sending} disabled={false} {...limits} edit={next => {
              if (error === 'asks.linear.refusals.linear_text_refused') setError(null);
              setEdited(next);
            }} />
            <p className="factory-ticket-review__share m-0">{t('asks.linear.later.share')}</p>
          </> : !error && <p role="status">{t('loading', { ns: 'factoryLibrary' })}</p>}
          {error && <p className="m-0 text-danger" role="alert">{t(error)}</p>}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button size="sm" onClick={onCancel} disabled={sending}>{t('lifecycle.cancel', { ns: 'factoryInbox' })}</Button>
        <Button size="sm" variant="primary" onClick={() => void confirm()} disabled={disabled} aria-busy={sending} aria-keyshortcuts={shortcut}>
          {t('asks.linear.action.ticket')}<kbd className="factory-ask__key" aria-hidden="true">{shortcutHint(shortcut)}</kbd>
        </Button>
      </ModalFooter>
    </div>
  </Modal>;
}

export function TicketProperty({ item, isOwner = true, onCreated }: {
  item: InboxWorkItem;
  isOwner?: boolean;
  onCreated?: () => void;
}) {
  const { t } = useTranslation('factory');
  const [reviewing, setReviewing] = useState(false);
  const [created, setCreated] = useState<TicketCreated | null>(null);
  const ticket = ticketSource(item);
  const linked = ticket?.provider === 'linear' ? ticket : created?.source;
  const skipped = !!item.no_ticket_at && !linked;
  const canCreate = skipped && isOwner && item.findings_page_id && item.state !== 'combined' && item.state !== 'dropped';
  const source = linked ?? ticket;
  if (!source && !skipped) return <dd className="factory-wi-props__none">{t('workItemPage.properties.noneYet', { ns: 'factoryInbox' })}</dd>;
  return <dd className="factory-wi-props__ticket">
    {source && <SafeCodeExternalLink value={source.url} className="btn-link">{source.ref}</SafeCodeExternalLink>}
    {skipped && <span>{t('asks.linear.noTicket')}</span>}
    {canCreate && <Button size="xs" onClick={() => setReviewing(true)}>{t('asks.linear.action.ticket')}</Button>}
    {canCreate && reviewing && <ReviewTicket id={item.id} onCancel={() => setReviewing(false)} onCreated={result => {
      setCreated(result);
      setReviewing(false);
      onCreated?.();
    }} />}
    {created && !created.findings_sync_started && <span role="status">{t('asks.linear.later.syncFailed')}</span>}
  </dd>;
}
