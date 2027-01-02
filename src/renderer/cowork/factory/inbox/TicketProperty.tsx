/* A skipped ticket can reopen a draft or an issue already in Linear.
   The preview binds the fields, issue and destination to a revision.
   Only confirmation authorizes the displayed operation and Findings sync. */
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
    case 'linear_recovery_required': return 'asks.linear.later.recovery';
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

function ReviewTicket({ id, onCancel, onResult }: {
  id: string;
  onCancel: (unconfirmed?: boolean) => void;
  /* A lost response also requires a refresh. */
  onResult: (result: TicketCreated | null) => void;
}) {
  const { t } = useTranslation('factory');
  const heading = useId();
  const changes = useId();
  const consent = useId();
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
  const existing = preview?.existing;
  const titleChanged = draft?.title !== preview?.card.title;
  const descriptionChanged = draft?.description !== preview?.card.description;
  const operation = !existing ? 'create' : titleChanged || descriptionChanged ? 'update' : 'link';
  const action = operation === 'create' ? 'asks.linear.action.ticket' : operation === 'link' ? 'asks.linear.later.link' : 'asks.linear.later.update';
  function cancel() {
    /* An interrupted read cannot clear a warning from an earlier attempt. */
    if (existing || error === 'asks.linear.later.recovery' || error === 'asks.linear.later.failed') onCancel(true);
    else onCancel(preview ? false : undefined);
  }

  async function confirm() {
    if (disabled || !preview || !draft || pending.current) return;
    pending.current = true;
    setSending(true);
    let created: TicketCreated;
    try {
      created = await createWorkItemTicket(id, {
        operation, revision: preview.revision, title: draft.title, description: draft.description, sync_findings: true,
      });
    } catch (cause) {
      pending.current = false;
      setSending(false);
      const message = refusal(cause, false);
      setError(message);
      if (message === 'asks.linear.later.failed') onResult(null);
      return;
    }
    onResult(created);
  }

  return <Modal open size="md" width="min(516px, 94vw)" labelledBy={heading} dismissible={!sending} onClose={cancel}>
    <ModalHeader id={heading} title={t(preview && !existing ? 'asks.linear.later.heading' : 'asks.linear.later.review')} />
    <div role="presentation" className="factory-ticket-review contents" onKeyDown={event => {
      if (event.target instanceof HTMLElement && event.target.closest('a, summary, button:not([aria-keyshortcuts])')) return;
      if (!isRowKey(event, mac) || event.nativeEvent.keyCode === 229) {
        /* A focused button would otherwise publish on plain Enter, or
           on a modified Enter the shortcut deliberately ignored. */
        if (event.key === 'Enter' && event.target instanceof HTMLButtonElement && event.target.getAttribute('aria-keyshortcuts') === shortcut) {
          event.preventDefault();
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void confirm();
    }}>
      <ModalBody>
        <div className="factory-ticket-review__draft grid min-w-0 gap-2 break-words text-ink">
          {preview && draft ? <>
            <p className="factory-ticket-review__connection m-0">
              {existing && <><SafeCodeExternalLink value={existing.url} className="btn-link">{existing.ref}</SafeCodeExternalLink>{' · '}</>}
              {t('asks.linear.later.connection', { connection: preview.connection })}
            </p>
            <LinearTicketForm write={preview.card} draft={draft} sending={sending} disabled={false} {...limits} edit={next => {
              if (error === 'asks.linear.refusals.linear_text_refused') setError(null);
              setEdited({ ...next, title: next.title.replace(/[\r\n\u0085\u2028\u2029]+/gu, ' ') });
            }} />
            {existing && <p id={changes} role="status" className="m-0 font-medium">
              {t(titleChanged && descriptionChanged ? 'asks.linear.later.replaceBoth'
                : titleChanged ? 'asks.linear.later.replaceTitle'
                  : descriptionChanged ? 'asks.linear.later.replaceDescription' : 'asks.linear.later.unchanged', { issue: existing.ref })}
            </p>}
            {operation === 'update' && <details>
              <summary className="cursor-pointer">{t('asks.linear.later.current')}</summary>
              {titleChanged && <p className="m-0 whitespace-pre-wrap">{preview.card.title}</p>}
              {descriptionChanged && <p className="m-0 whitespace-pre-wrap">{preview.card.description || t('asks.linear.empty')}</p>}
            </details>}
            <div id={consent} className="factory-ticket-review__share grid gap-1">
              <p className="m-0">{t('asks.linear.later.share')}</p>
              <p className="m-0">{t('asks.linear.later.findings')}</p>
            </div>
          </> : !error && <p role="status">{t('loading', { ns: 'factoryLibrary' })}</p>}
          {error && <p className="m-0 text-danger" role="alert">{t(error)}</p>}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button size="sm" onClick={cancel} disabled={sending}>{t('lifecycle.cancel', { ns: 'factoryInbox' })}</Button>
        {preview && <Button size="sm" variant="primary" onClick={() => void confirm()} disabled={disabled} aria-busy={sending}
          aria-describedby={existing ? changes + ' ' + consent : consent} aria-keyshortcuts={shortcut}>
          {t(action)}<kbd className="factory-ask__key" aria-hidden="true">{shortcutHint(shortcut)}</kbd>
        </Button>}
      </ModalFooter>
    </div>
  </Modal>;
}

export function TicketProperty({ item, isOwner = true, onCreated: refresh }: {
  item: InboxWorkItem;
  isOwner?: boolean;
  onCreated?: () => void;
}) {
  const { t } = useTranslation('factory');
  const [reviewing, setReviewing] = useState(false);
  const [created, setCreated] = useState<TicketCreated | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const ticket = ticketSource(item);
  const linked = ticket?.provider === 'linear' ? ticket : created?.source;
  const skipped = !!item.no_ticket_at && !linked;
  const unconfirmed = !linked && (uncertain || item.ticket_creation_unconfirmed);
  const canReview = skipped && isOwner && item.findings_page_id && item.state !== 'combined' && item.state !== 'dropped';
  const source = linked ?? ticket;
  if (!source && !skipped && !unconfirmed) return <dd className="factory-wi-props__none">{t('workItemPage.properties.noneYet', { ns: 'factoryInbox' })}</dd>;
  return <dd className="factory-wi-props__ticket">
    {source && <SafeCodeExternalLink value={source.url} className="btn-link">{source.ref}</SafeCodeExternalLink>}
    {unconfirmed ? <span role="status">{t('asks.linear.later.unconfirmed')}</span> : skipped && <span>{t('asks.linear.noTicket')}</span>}
    {canReview && <Button size="xs" onClick={() => setReviewing(true)}>{t(unconfirmed ? 'asks.linear.later.review' : 'asks.linear.action.ticket')}</Button>}
    {canReview && reviewing && <ReviewTicket id={item.id} onCancel={unresolved => {
      if (unresolved !== undefined) setUncertain(unresolved);
      setReviewing(false);
    }} onResult={result => {
      if (result) {
        setCreated(result);
        setReviewing(false);
      } else setUncertain(true);
      refresh?.();
    }} />}
    {created && !created.findings_sync_started && <span role="status">{t('asks.linear.later.syncFailed')}</span>}
  </dd>;
}
