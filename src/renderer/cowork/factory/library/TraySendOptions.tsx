import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TrayWriterHarness } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import type { FactoryCliVersions } from '../../../../shared/factory-cli';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { harnessNotInstalled, useCliVersions } from '../useCliVersions';
import { trayAgentName, type TrayRecipient } from './trayModel';
import type { LibraryTray } from './useLibraryTray';

function stateLine(recipient: TrayRecipient, harness?: TrayWriterHarness) {
  if (recipient.kind === 'none') return 'missing';
  const state = recipient.state;
  if (state === 'unavailable') return 'unavailable';
  if (state === 'idle') return harness === 'codex_engine' ? 'idleEngine' : harness === 'anton' ? 'idleChat' : 'idle';
  if (state === 'working' || state === 'needs_you' || state === 'resume' || state === 'resumeWithCoordinator') return state;
  return state === 'tab_gone' ? 'endedRecipient' : 'held';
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
  /* Only an ended writer's line can say its harness is missing, so a page
     with a live writer reads no CLI versions. */
  const writer = tray.to === 'writer' ? tray.recipient : tray.writer;
  const cli = useCliVersions(writer.kind === 'writer' && writer.state === 'tab_gone');
  const id = useId();
  const name = tray.writer.kind === 'none' ? '' : trayAgentName(factory, snapshot, tray.writer.sessionId, tray.writer.name);
  const label = tray.to === 'writer' ? name : t('writers.coordinator');
  return <section className="library-tray-options">
    {tray.coordinator.kind === 'none' && tray.to === 'coordinator' && <p>{t('trayDelivery.missing')}</p>}
    <details>
      <summary>{t('trayDelivery.recipient')} <strong>{label}</strong><ChevronDown size={12} aria-hidden="true" /></summary>
      <fieldset disabled={tray.sending}>
        <legend className="sr-only">{t('trayDelivery.recipient')}</legend>
        {(['writer', 'coordinator'] as const).map(to => {
          const who = to === tray.to ? tray.recipient : tray[to];
          if (to === 'writer' && who.kind === 'none') return null;
          const title = to === 'writer' ? name : t('writers.coordinator');
          const description = to === 'writer'
            ? workItem ? t('trayDelivery.writer', { workItem }) : t('trayDelivery.pageWriter')
            : t('trayDelivery.coordinator', { project });
          const harness = to === 'writer' ? tray.writerHarness : tray.coordinatorHarness;
          /* An ended writer whose harness is missing can't reopen, so its
             line says so in place of the Ended line, and names the
             coordinator only when the project has one. */
          const status = who.kind === 'writer' && who.state === 'paused'
            ? factory('tray.reasons.writer_paused', { agent: title })
            : to === 'writer' && harnessMissing(who, harness, cli)
              ? t(tray.coordinator.kind === 'none' ? 'trayDelivery.harnessMissing' : 'traySent.reopenOff.harness_missing', { agent: title })
              : t('trayDelivery.' + stateLine(who, harness));
          const labelId = id + '-' + to;
          return <label key={to} aria-labelledby={labelId}>
            <input type="radio" name={id + '-recipient'} checked={tray.to === to} disabled={who.kind === 'none' || (to === 'writer' && tray.writerUnavailable)}
              onChange={() => tray.setTo(to)} />
            <span id={labelId}><strong>{title}</strong><small>{description} {status}</small></span>
          </label>;
        })}
      </fieldset>
    </details>
    <fieldset className="library-tray-intents" disabled={tray.sending}>
      <legend className="sr-only">{t('trayDelivery.intent')}</legend>
      {(['discuss', 'start_line'] as const).map(intent => <label key={intent}>
        <input type="radio" name={id + '-intent'} checked={tray.intent === intent} onChange={() => tray.setIntent(intent)} />
        <span>{t('trayDelivery.' + intent)}</span>
      </label>)}
    </fieldset>
    <textarea rows={1} disabled={tray.sending} value={tray.summary} aria-label={t('trayDelivery.summary')}
      placeholder={t('trayDelivery.summary')} onChange={event => tray.setSummary(event.target.value)} />
    {tray.oversize && <p role="status">{t('trayDelivery.oversize', { length: tray.oversize.length, limit: tray.oversize.limit })}</p>}
    {tray.previewFailed && <p role="alert">{t('trayDelivery.previewFailed')} <button type="button"
      className="library-props__link" onClick={tray.retryPreview}>{t('retry')}</button></p>}
  </section>;
}
