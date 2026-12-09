/*
 * A work item's agents, one bordered row each: the agent's kind ("Build"),
 * its harness, model and effort as the Agents list writes them, and its
 * state as a word beside a colored dot. A row opens the agent's page.
 */
import { useTranslation } from '../../../lib/i18n';
import StatusDot, { type StatusTone } from '../../components/collection/StatusDot';
import Badge from '../../components/ui/Badge';
import { Collapsible } from '../../components/ui/Collapsible';
import { openFactoryAgentPage } from '../agent/agentPage';
import { GROUP_TONES } from '../agents/AgentRow';
import { agentTitle, pickLine } from '../agents/agentsLabels';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import type { InboxAgent } from './inboxModel';

/* Done is green and Failed red; every other state takes its group's tone,
   as the Agents list's dots do. */
export function agentTone(agent: Pick<InboxAgent, 'state' | 'group'>): StatusTone {
  if (agent.state === 'done') return 'success';
  if (agent.state === 'failed') return 'danger';
  return GROUP_TONES[agent.group];
}

function openAgent(agent: InboxAgent) {
  openFactoryAgentPage(agent.harness === 'codex_engine' ? {
    harness: 'codex_engine', sessionId: agent.session_id, workItemId: agent.work_item_id,
    name: agent.name, flowAgent: agent.flow_agent,
  } : agent.session_id);
}

export interface WorkItemAgentsProps {
  agents: InboxAgent[];
  /* Cowork's composer catalog, which names an Anton agent's model (pickLine). */
  models: readonly ModelPickerSource[] | undefined;
}

export function WorkItemAgents({ agents, models }: WorkItemAgentsProps) {
  const { t } = useTranslation('factoryInbox');
  const { t: agentsT } = useTranslation('factoryAgents');
  if (agents.length === 0) return null;
  return <Collapsible defaultOpen title={<>{t('fields.agents')}<span className="ms-2 tabular-nums text-ink-4">{agents.length}</span></>}>
    <ul className="m-0 grid list-none gap-1.5 p-0">
      {agents.map(agent => {
        const title = agentTitle(t, agent);
        const picks = pickLine(agentsT, agent, models);
        const state = agent.state ? t('agentStates.' + agent.state) : agentsT('groups.' + agent.group);
        /* The button's name is the row's words with separators, so a screen
           reader hears "Build · Claude Code · Opus 5.5 · High · Working". */
        const name = [title, picks, agent.pick?.ultracode ? t('fields.ultracode') : null, state].filter(Boolean).join(' · ');
        return <li key={agent.session_id}>
          <button type="button" aria-label={name} onClick={() => openAgent(agent)}
            className="flex w-full cursor-pointer items-center gap-2 rounded-[9px] border border-solid border-[var(--line)] bg-surface px-2.5 py-2 text-left hover:border-[var(--line-2)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <span className="min-w-0 flex-1 truncate">
              <span className="text-[13px] text-ink">{title}</span>
              {picks && <span className="ms-2 text-xs text-ink-3">{picks}</span>}
            </span>
            {agent.pick?.ultracode && <Badge size="sm" variant="accent">{t('fields.ultracode')}</Badge>}
            <StatusDot tone={agentTone(agent)}>{state}</StatusDot>
          </button>
        </li>;
      })}
    </ul>
  </Collapsible>;
}
