/*
 * The card at the top of the work items list after Cowork closed
 * unexpectedly: when it closed, how many agents were open, and each agent by
 * its kind, with its work item's title or, for the coordinator, its project.
 * An agent the Inbox confirms came back reads "Back", or "Back, idle" when
 * it came back idle. An agent that one of its Project's extra folders kept from
 * coming back names the folder, with Retry and Project settings. An agent
 * that the Library folder check kept from coming back, since one of its
 * config folders is, holds or sits inside a Project's Library folder, names
 * both folders, as its page's Resume line does, with Retry. A Codex agent
 * whose process exited with an error before the agent came back says so, with
 * the Resume of its Agents row, which shows its note first, once the Inbox's
 * snapshot has its `not_back` line. When no
 * unexpected close left a card, as after a quit and a reopen, such agents
 * show on a card of their own. Dismiss closes the card until Cowork closes
 * unexpectedly again, or a check stops a restore again, and changes no
 * agent. Desktop main keeps the card and the notices per store.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { RestoreCard as RestoreCardData, RestoreCardAgent, RestoreStopNotice } from '../../../../shared/factory-launch';
import type { SessionState } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch, host } from '../../../platform/host';
import Button from '../../components/ui/Button';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { libraryFolderOverlapText } from '../launch/LaunchChecks';
import { useAgentResume, type ResumeOptions } from '../resume/AgentResume';
import { openFactoryAgentTerminal } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { dateTitle, dayLabel, type Translate } from './inboxLabels';
import type { LineCode } from './inboxModel';
import { useNow } from './useNow';
import './RestoreCard.css';

const LOGGER = 'renderer.factory';
/* The Work items list's selected pill, under the card (WorkItemsList.tsx). */
const WORK_ITEMS_PILL = '[data-testid="factory-work-items"] [role="tab"][aria-selected="true"]';

async function reportFailure(action: () => Promise<void>, event: string): Promise<void> {
  try {
    await action();
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', event, error);
  }
}

/* The card desktop main holds for the current store, or null while none
   shows. It reads the card on mount, since the restore can save it before
   the list mounts, and follows every change after that. */
function useRestoreCard(): [RestoreCardData | null, (card: RestoreCardData | null) => void] {
  const [card, setCard] = useState<RestoreCardData | null>(null);
  useEffect(() => {
    let active = true;
    /* A card pushed while the read is in flight is newer than its answer. */
    let pushed = false;
    const unsubscribe = factoryLaunch.onRestoreCard?.((next) => {
      pushed = true;
      if (active) setCard(next);
    });
    void reportFailure(async () => {
      const current = await factoryLaunch.restoreCard?.();
      if (active && !pushed && current !== undefined) setCard(current);
    }, 'restore_card_read_failed');
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);
  return [card, setCard];
}

/* The agents whose restore one of their Project's extra folders or the
   Library folder check stopped, as desktop main keeps them for the current
   store: read on mount, since the restore can stop one before the list
   mounts, then each new one as main pushes it. An agent that comes back
   leaves the list. Retry runs the restore pass again and reads the list once
   it ends, so an agent whose folder is still missing, or whose config folder
   still overlaps a Library folder, keeps its notice. */
function useExtraFolderNotices() {
  const [notices, setNotices] = useState<readonly RestoreStopNotice[]>([]);
  const [retrying, setRetrying] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const offNotice = factoryLaunch.onExtraFolderUnavailable?.((notice) => {
      if (mounted.current) setNotices((current) => [...current.filter((item) => item.sessionId !== notice.sessionId), notice]);
    });
    /* Manual Resume sends opened. An automatic return sends relaunched. Either
       can arrive before the initial read of notices comes back. */
    let returned: Set<string> | null = new Set();
    let active = true;
    const clearNotice = (sessionId: string) => {
      returned?.add(sessionId);
      if (active) setNotices((current) => current.filter((item) => item.sessionId !== sessionId));
    };
    const offRelaunched = factoryLaunch.onRelaunched?.(clearNotice);
    const offOpened = factoryLaunch.onOpened?.((agent) => clearNotice(agent.sessionId));
    void reportFailure(async () => {
      const kept = await factoryLaunch.extraFoldersUnavailable?.();
      /* A notice pushed while the read was in flight is newer than its answer. */
      if (active && kept) {
        const remaining = kept.filter((item) => !returned?.has(item.sessionId));
        setNotices((current) => [...remaining.filter((item) => !current.some((pushed) => pushed.sessionId === item.sessionId)), ...current]);
      }
      returned = null;
    }, 'extra_folder_notices_read_failed');
    return () => {
      mounted.current = false;
      active = false;
      offOpened?.();
      offNotice?.();
      offRelaunched?.();
    };
  }, []);
  const dismiss = (sessionIds: readonly string[]) => {
    setNotices((current) => current.filter((item) => !sessionIds.includes(item.sessionId)));
    for (const sessionId of sessionIds) {
      void reportFailure(async () => { await factoryLaunch.dismissExtraFolderUnavailable?.(sessionId); }, 'extra_folder_notice_dismiss_failed');
    }
  };
  const retry = async () => {
    setRetrying(true);
    await reportFailure(async () => {
      await factoryLaunch.retryExtraFolders?.();
      const kept = await factoryLaunch.extraFoldersUnavailable?.();
      if (mounted.current && kept) setNotices(kept);
    }, 'extra_folders_retry_failed');
    if (mounted.current) setRetrying(false);
  };
  return { notices, retrying, dismiss, retry };
}

/* An agent as a notice row names it, from the Inbox's snapshot. */
export interface RestoreNoticeAgent {
  readonly name: string;
  readonly flowAgent: string;
  readonly workItemTitle: string | null;
  readonly projectLabel: string | null;
  readonly projectId: string;
  readonly state?: SessionState | null;
  readonly lineCode?: LineCode | null;
  readonly launchSeq?: number | null;
  readonly canResume?: boolean;
}

/* The notice's Project settings. It reads App's Project settings opener, so
   it mounts only on a notice row. */
function ProjectSettingsButton({ projectId }: { projectId: string }) {
  const { t } = useTranslation('factoryInbox');
  const openProjectSettings = useOpenFactoryProjectSettings();
  return <Button size="sm" variant="default" onClick={() => openProjectSettings(projectId)}>{t('restoreCard.projectSettings')}</Button>;
}

/* What follows an agent's name on its row: why it isn't back, with Retry,
   and Project settings for a missing extra folder, or how it came back. */
function RowEnd({ t, agent, notice, listed, retrying, onRetry, onResume }: {
  t: Translate;
  agent: RestoreCardAgent | null;
  notice: RestoreStopNotice | undefined;
  listed: RestoreNoticeAgent | undefined;
  retrying: boolean;
  onRetry: () => void;
  onResume: (sessionId: string, options: ResumeOptions) => Promise<boolean>;
}) {
  const { t: factoryT } = useTranslation('factory');
  const [resuming, setResuming] = useState(false);
  const [continued, setContinued] = useState(false);
  /* The first snapshot can still describe the process that crashed. A
     newer refused launch supersedes a previous folder notice on Retry. */
  const state = agent?.previousLaunchSeq !== undefined && (listed?.launchSeq ?? 0) <= agent.previousLaunchSeq
    ? null : listed?.state;
  const notBack = state === 'stopped' && listed?.lineCode === 'not_back';
  if (notice && !(agent && notBack)) {
    const missing = 'folder' in notice;
    return <>
      <span className="factory-restore__missing">{missing
        ? t('restoreCard.extraFolder', { folder: displayFolder(notice.folder, host.homeDir) })
        : libraryFolderOverlapText(notice.overlap, factoryT)}</span>
      <Button size="sm" variant="primary" disabled={retrying} focusableWhenDisabled onClick={onRetry}>{t('restoreCard.retry')}</Button>
      {missing && listed && <ProjectSettingsButton projectId={listed.projectId} />}
    </>;
  }
  const resume = async (sessionId: string, options: ResumeOptions) => {
    setResuming(true);
    try { return await onResume(sessionId, options); }
    finally { setResuming(false); }
  };
  if (!agent) return null;
  if (notBack) {
    const agentName = agentTitle(t, { name: agent.name, flow_agent: agent.flowAgent });
    return <>
      <span className="factory-restore__missing factory-restore__missing--short">{t('line.notBack', { ns: 'factoryAgents' })}</span>
      {listed?.canResume && <Button size="sm" variant="primary" disabled={resuming} aria-label={factoryT('agent.resumeAgent', { agent: agentName })}
        onClick={event => { void resume(agent.sessionId, { origin: 'agents', anchor: event.currentTarget, agentName }); }}>{factoryT('agent.resume')}</Button>}
    </>;
  }
  /* A failed spawn may have left a stopped Codex agent. A subsequent
     Resume has its own launch and can still bring that agent back. */
  if (agent.back === 'not_back' && agent.previousLaunchSeq === undefined) return null;
  if (!state) return <span className="factory-restore__status">{t('add.checking', { ns: 'factoryAgents' })}</span>;
  /* A person with their own telemetry exporter can see a running Codex
     prompt before any hook tells Cowork that the agent started. */
  if (state === 'starting' || state === 'waiting_on_trust' || state === 'waiting_on_setup' || state === 'waiting_on_approval') {
    return <span className="factory-restore__continue">
      <span className="factory-restore__question">{t('line.starting', { ns: 'factoryAgents' })}</span>
      <Button size="sm" onClick={() => openFactoryAgentTerminal(agent.sessionId)}>{factoryT('asks.openTerminal')}</Button>
    </span>;
  }
  if (state === 'stopped' || state === 'failed' || state === 'done' || state === 'stopping') return null;
  const interrupted = agent.back === 'back' && agent.interrupted && listed?.canResume && (state === 'interrupted'
    || (state === 'idle' && listed.lineCode === 'interrupted_step'));
  if (interrupted && !continued) return <span className="factory-restore__continue">
    <span className="factory-restore__question">{t('restoreCard.interrupted')}</span>
    <Button size="sm" variant="primary" disabled={resuming} onClick={async event => {
      if (await resume(agent.sessionId, { origin: 'restore', anchor: event.currentTarget })) setContinued(true);
    }}>{t('restoreCard.continue')}</Button>
  </span>;
  return <span className="factory-restore__status">
    <Check size={14} className="factory-restore__check" aria-hidden />{agent.back === 'back_idle' ? t('restoreCard.backIdle') : t('restoreCard.back')}
  </span>;
}

export function RestoreCard({ noticeAgent }: {
  /* The agent a notice names, as the Inbox's snapshot lists it. A notice
     for an agent the snapshot doesn't list yet waits for it, unless the
     card lists that agent. */
  noticeAgent?: (sessionId: string) => RestoreNoticeAgent | undefined;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const [card, setCard] = useRestoreCard();
  const now = useNow();
  const { requestResume, popover } = useAgentResume();
  const { notices, retrying, dismiss: dismissNotices, retry } = useExtraFolderNotices();
  const headerId = useId();
  const section = useRef<HTMLElement>(null);
  /* Set when a Retry held focus, so focus that its row's going dropped
     moves to the Work items list's selected pill. */
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current || retrying) return;
    refocus.current = false;
    const document = section.current?.ownerDocument ?? window.document;
    if (!document.activeElement || document.activeElement === document.body) {
      document.querySelector<HTMLElement>(WORK_ITEMS_PILL)?.focus();
    }
  });
  const onCard = new Set(card?.agents.map((agent) => agent.sessionId));
  const shown = notices.filter((notice) => onCard.has(notice.sessionId) || noticeAgent?.(notice.sessionId));
  if (!card && shown.length === 0) return null;

  const noticeFor = (sessionId: string) => shown.find((notice) => notice.sessionId === sessionId);
  const onRetry = () => {
    refocus.current = section.current?.contains(section.current.ownerDocument.activeElement) ?? false;
    void retry();
  };
  const dismiss = () => {
    /* The Dismiss button goes with the card, so focus moves to the selected
       pill first rather than dropping to the page. */
    section.current?.ownerDocument.querySelector<HTMLElement>(WORK_ITEMS_PILL)?.focus();
    dismissNotices(shown.map((notice) => notice.sessionId));
    if (!card) return;
    setCard(null);
    void reportFailure(async () => { await factoryLaunch.dismissRestoreCard?.(); }, 'restore_card_dismiss_failed');
  };
  const rows = [
    ...(card?.agents ?? []).map((agent) => ({ sessionId: agent.sessionId, agent, listed: noticeAgent?.(agent.sessionId) })),
    ...shown.filter((notice) => !onCard.has(notice.sessionId))
      .map((notice) => ({ sessionId: notice.sessionId, agent: null, listed: noticeAgent?.(notice.sessionId) })),
  ];
  const header = card
    ? t('restoreCard.header', { time: dayLabel(card.closedAt, now, i18n.language), count: card.agentCount })
    : t('restoreCard.notBack', { count: shown.length });
  return <section ref={section} className="factory-restore" aria-labelledby={headerId}>
    <div className="factory-restore__header">
      <p id={headerId} className="factory-restore__title" title={card ? dateTitle(card.closedAt, i18n.language) : undefined}>{header}</p>
      <button type="button" className="factory-restore__dismiss" aria-label={t('restoreCard.dismiss')} title={t('restoreCard.dismiss')}
        onClick={dismiss}>
        <X size={18} aria-hidden />
      </button>
    </div>
    {rows.length > 0 && <ul className="factory-restore__rows">
      {rows.map(({ sessionId, agent, listed }) => {
        const name = agent ? { name: agent.name, flow_agent: agent.flowAgent } : { name: listed!.name, flow_agent: listed!.flowAgent };
        const detail = agent ? agent.workItemTitle ?? agent.projectLabel : listed!.workItemTitle ?? listed!.projectLabel;
        return <li key={JSON.stringify([card?.closedAt, sessionId])} className="factory-restore__row">
          <span className="factory-restore__name">{agentTitle(t, name)}</span>
          {detail && <span className="factory-restore__detail">· {detail}</span>}
          <RowEnd t={t} agent={agent} notice={noticeFor(sessionId)} listed={listed} retrying={retrying} onRetry={onRetry} onResume={requestResume} />
        </li>;
      })}
    </ul>}
    {popover}
  </section>;
}
