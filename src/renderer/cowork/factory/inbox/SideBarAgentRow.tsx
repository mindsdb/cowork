/*
 * An agent's own row in the side bar (sideBarAgents): "Session 1 · Add retry
 * to the sync job" or "Coordinator · general", then what it asks, or Working
 * or Pausing, and the time. SessionLine is a working session's one line under its work
 * item's row.
 */
import { useTranslation } from '../../../lib/i18n';
import { agentTitle, askingLine } from '../agents/agentsLabels';
import { openFactoryAgentPage } from '../agent/agentPage';
import { coordinatorAskTarget } from '../asks/types';
import { PartTime } from '../parts/PartTime';
import { StateDot } from '../parts/StateDot';
import { dateTitle, duration } from './inboxLabels';
import { agentChip, agentChipKey, agentDot } from './agentControl';
import type { InboxAgent } from './inboxModel';
import type { SideBarAgent } from './sideBarAgents';
import type { FactoryInbox } from './useFactoryInbox';
import { workWordKey } from './stageState';
import './side-bar-agents.css';

/* The row's id among the list's J and K stops. */
export function sideBarAgentStop(row: SideBarAgent): string {
  return 'agent:' + (row.entry && row.agent ? row.agent.session_id : row.projectId);
}

export function SideBarAgentRow({ row, now, current, inbox, projectName }: {
  row: SideBarAgent; now: number; current: boolean; inbox: FactoryInbox; projectName: (id: string) => string | undefined;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { t: agents } = useTranslation('factoryAgents');
  const asks = row.group === 'needs_you';
  const chip = row.agent ? agentChip(row.agent, 'working') : 'working';
  const line = asks ? askingLine(agents, row.agent, row.ask) : t(agentChipKey(chip));
  const session = row.entry && row.agent;
  const open = () => {
    if (session) openFactoryAgentPage(session.session_id);
    else inbox.showNotification(row.ask ? coordinatorAskTarget(row.ask, inbox.listSnapshot?.epoch)
      : { kind: 'coordinator', projectId: row.projectId, section: 'chat' });
  };
  return <li data-list-stop={sideBarAgentStop(row)} data-needs-you-item={session && asks ? session.session_id : undefined} tabIndex={-1}
    className="flex flex-col rounded-sm focus:outline-2 focus:outline-solid focus:outline-accent">
    <button type="button" className="nav-item factory-sidebar__item h-auto !py-1 min-w-0 flex-1 text-left" onClick={open} aria-current={current ? 'page' : undefined}>
      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <span className="flex h-5 min-w-0 items-center gap-2">
          <StateDot state={asks ? 'needs_you' : agentDot(chip)} label={asks ? t(workWordKey('needs_you')) : undefined} />
          <span className="factory-sidebar__item-title min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
            {session && row.entry ? <>{agentTitle(t, session)}<span className="text-ink-3"> · {row.entry.item.title}</span></>
              : t('notifications.banner.coordinator', { ns: 'factory', project: projectName(row.projectId) ?? row.projectId })}
          </span>
        </span>
        <span className="factory-sidebar__item-line flex h-[18px] min-w-0 items-center gap-2 pl-[15px] text-[11.5px] leading-[18px] text-ink-3">
          <span className={asks ? 'factory-sidebar__asks text-accent-2 dark:text-cyan-300' : 'factory-progress-label'} title={line}>{line}</span>
          <span className="ml-auto inline-flex shrink-0 items-center whitespace-nowrap">
            <PartTime kind={asks ? 'waiting' : 'running'} value={duration(t, row.since, now)} title={dateTitle(row.since, i18n.language)} />
          </span>
        </span>
      </span>
    </button>
  </li>;
}

export function SessionLine({ agent, now, current }: { agent: InboxAgent; now: number; current: boolean }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const chip = agentChip(agent, 'working');
  return <button type="button" className="nav-item factory-sidebar__item factory-sidebar__session" aria-current={current ? 'page' : undefined}
    onClick={() => openFactoryAgentPage(agent.session_id)}>
    <span className="factory-sidebar__elbow" aria-hidden="true" />
    <StateDot state={agentDot(chip)} label={chip === 'pausing' ? t(agentChipKey(chip)) : undefined} />
    <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{agentTitle(t, agent)}</span>
    <PartTime kind="running" value={duration(t, agent.state_since, now)} title={dateTitle(agent.state_since, i18n.language)} />
  </button>;
}
