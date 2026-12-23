import { ChevronDown } from 'lucide-react';
import { isOneOf, type TrayIntent, type TrayRecipientKind, type TrayWriterHarness } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Radio, RadioGroup } from '../../components/ui/RadioGroup';
import type { FactoryCliVersions } from '../../../../shared/factory-cli';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useNow } from '../inbox/useNow';
import { harnessNotInstalled, useCliVersions } from '../useCliVersions';
import { holdsOverFreeBox, trayAgentName, writerSession, type TrayRecipient } from './trayModel';
import type { LibraryTray } from './useLibraryTray';

/* The choices, in the order they show. */
const RECIPIENTS: readonly TrayRecipientKind[] = ['writer', 'coordinator'];
const INTENTS: readonly TrayIntent[] = ['discuss', 'start_line'];

/* `notReady` says the writer holds the notes even over a free input box
   (holdsOverFreeBox). */
function stateLine(recipient: TrayRecipient, notReady: boolean, harness?: TrayWriterHarness, off = false, replacing = false) {
  if (replacing) return 'coordinatorReplacing';
  if (off) return 'coordinatorOff';
  if (recipient.kind === 'none') return 'missing';
  const state = recipient.state;
  if (state === 'unavailable') return 'unavailable';
  if (state === 'idle') return harness === 'codex_engine' ? 'idleEngine' : harness === 'anton' ? 'idleChat' : 'idle';
  /* A Stop that waits on the running turn or the open ask holds the notes. */
  if (state === 'working' || state === 'needs_you') return notReady ? 'notReady' : state;
  if (state === 'resume' || state === 'resumeWithCoordinator') return state;
  if (state === 'tab_gone') return 'endedRecipient';
  return notReady ? 'notReady' : 'held';
}

/* Whether an ended writer's Reopen would find no CLI for its harness. */
function harnessMissing(recipient: TrayRecipient, harness: TrayWriterHarness | undefined, cli: FactoryCliVersions | null): boolean {
  return recipient.kind === 'writer' && recipient.state === 'tab_gone' && harnessNotInstalled(harness, cli);
}

/** The user's choices stay with the page, including when Cmd+Enter sends from its reader. */
export function TraySendOptions({ tray, project, workItem }: { tray: LibraryTray; project: string; workItem: string | null }) {
  const { t } = useTranslation('factoryLibrary');
  const { t: factory } = useTranslation('factory');
  const snapshot = useInboxSnapshot();
  const now = useNow();
  /* Only an ended writer's line can say its harness is missing, so a page
     with a live writer reads no CLI versions. */
  const writer = tray.to === 'writer' ? tray.recipient : tray.writer;
  const cli = useCliVersions(writer.kind === 'writer' && writer.state === 'tab_gone');
  const name = tray.writer.kind === 'none' ? '' : trayAgentName(factory, snapshot, tray.writer.sessionId, tray.writer.name);
  const label = tray.to === 'writer' ? name : t('writers.coordinator');
  return <section className="library-tray-options">
    {tray.coordinator.kind === 'none' && !tray.coordinatorOff && tray.to === 'coordinator' && <p>{t('trayDelivery.missing')}</p>}
    <details>
      <summary>{t('trayDelivery.recipient')} <strong>{label}</strong><ChevronDown size={12} aria-hidden="true" /></summary>
      <RadioGroup className="library-tray-recipients" aria-label={t('trayDelivery.recipient')} disabled={tray.sending}
        value={tray.to} onValueChange={to => { if (isOneOf(RECIPIENTS, to)) tray.setTo(to); }}>
        {RECIPIENTS.map(to => {
          const who = to === tray.to ? tray.recipient : tray[to];
          /* A coordinator that isn't running is a choice: Send starts it. */
          const off = to === 'coordinator' && tray.coordinatorOff;
          if (to === 'writer' && who.kind === 'none') return null;
          const title = to === 'writer' ? name : t('writers.coordinator');
          const description = to === 'writer'
            ? workItem ? t('trayDelivery.writer', { workItem }) : t('trayDelivery.pageWriter')
            : t('trayDelivery.coordinator', { project });
          const harness = to === 'writer' ? tray.writerHarness : tray.coordinatorHarness;
          /* An ended writer whose harness is missing can't reopen, so its
             line says so in place of the Ended line, and names the
             coordinator only when the project has one. */
          const notReady = who.kind === 'writer' && holdsOverFreeBox(writerSession(snapshot, who.sessionId), who.agentState, now);
          const status = who.kind === 'writer' && who.state === 'paused'
            ? factory('tray.reasons.writer_paused', { agent: title })
            : to === 'writer' && harnessMissing(who, harness, cli)
              ? t(tray.coordinator.kind === 'none' ? 'trayDelivery.harnessMissing' : 'traySent.reopenOff.harness_missing', { agent: title })
              : t('trayDelivery.' + stateLine(who, notReady, harness, off, to === 'coordinator' && tray.coordinatorReplacing));
          return <Radio key={to} value={to} size="sm" className="library-tray-option"
            disabled={(who.kind === 'none' && !off) || (to === 'writer' && tray.writerUnavailable)}>
            <span><strong>{title}</strong><small>{description} {status}</small></span>
          </Radio>;
        })}
      </RadioGroup>
    </details>
    <RadioGroup className="library-tray-intents" aria-label={t('trayDelivery.intent')} disabled={tray.sending}
      value={tray.intent} onValueChange={intent => { if (isOneOf(INTENTS, intent)) tray.setIntent(intent); }}>
      {INTENTS.map(intent => <Radio key={intent} value={intent} size="sm" className="library-tray-option">
        <span>{t('trayDelivery.' + intent)}</span>
      </Radio>)}
    </RadioGroup>
    <textarea rows={1} disabled={tray.sending} value={tray.summary} aria-label={t('trayDelivery.summary')}
      placeholder={t('trayDelivery.summary')} onChange={event => tray.setSummary(event.target.value)} />
    {tray.oversize && <p role="status">{t('trayDelivery.oversize', { length: tray.oversize.length, limit: tray.oversize.limit })}</p>}
    {tray.previewFailed && <p role="alert">{t('trayDelivery.previewFailed')} <Button variant="link"
      className="whitespace-nowrap" onClick={tray.retryPreview}>{t('retry')}</Button></p>}
  </section>;
}
