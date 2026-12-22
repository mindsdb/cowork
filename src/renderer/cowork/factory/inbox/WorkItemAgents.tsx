/*
 * A work item's agents, under one group bar per state that has agents, in the
 * Agents list's order. Each agent is one dense row: its state dot and its
 * name, then its harness and model, its effort, Ultracode or its access mode,
 * and its open asks as chips, then its state in words ("Waiting on you",
 * "Signed off 2:16 PM") in one column on every row, and its time in state.
 * The agent's step stays on the Steps card, and its findings on the Findings
 * card (WorkItemFindings). The chips move to a line of their own under the
 * name when the row can't hold both, and on every row under 660px of list,
 * so the name shows whole. A row opens the agent's page, on its Terminal for
 * a Claude Code agent; with ⌘ or Ctrl it opens in the other pane.
 *
 * The agents that build a split's parts nest under the agent that split the
 * work, on a connector line: "Build a", then its part's sub-issue, its
 * behavior and its effort, with no harness or Ultracode chip of its own. A
 * stopped part says why it stopped, in red, with Run again, which starts its
 * agent again on its part. The reason takes a line of its own when a
 * sub-issue leads the part's line.
 */
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { useId } from 'react';
import { SquareTerminal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { startAgainFailedLine } from '../agent/resumeFailedLine';
import { useRelaunch } from '../agent/useRelaunch';
import type { StatusTone } from '../../components/collection/StatusDot';
import { effortLabel } from '../../code/reasoning';
import { isPermissionMode, PERMISSION_LABELS } from '../../code/permissions';
import { GROUP_TONES } from '../agents/AgentRow';
import { agentTitle } from '../agents/agentsLabels';
import { catalogModelName, modelName } from '../agent/agentPage';
import { harnessName } from '../harness/harnessName';
import { AccessChip, AttentionChip, DenseRow, EffortChip, GroupBar, PartTime, PropertyChip, UltracodeChip, useGroupFolds, type PartTimeKind } from '../parts';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { ANTON_NAME, clockTime, dateTitle, dayLabel, duration, type Translate } from './inboxLabels';
import { stoppedStartAgain, type AgentGroup, type InboxAgent } from './inboxModel';
import { otherPane, type AgentGroupView, type AgentRowState, type AgentRowView, type PartRowView } from './workItemView';
import { useNow } from './useNow';

/* Done is green and Failed red; every other state takes its group's tone,
   as the Agents list's dots do. */
export function agentTone(agent: Pick<InboxAgent, 'state' | 'group'>): StatusTone {
  if (agent.state === 'done') return 'success';
  if (agent.state === 'failed') return 'danger';
  return GROUP_TONES[agent.group];
}

/* "Claude · MindsHub · Opus 5.5", or "Anton · Sonnet 5.5" in the composer's names,
   with no effort: the effort has its own chip. */
export function harnessModel(agentsT: Translate, agent: Pick<InboxAgent, 'harness' | 'pick'>, models: readonly ModelPickerSource[] | undefined):
  string | null {
  const model = agent.pick?.model;
  if (agent.harness === 'anton') return [ANTON_NAME, model ? catalogModelName(model, models) : null].filter(Boolean).join(' · ');
  return [harnessName(agentsT, agent.harness, agent.pick?.launch_mode), model ? modelName(model) : null].filter(Boolean).join(' · ') || null;
}

/* How an open from the page lands: in this pane, or with ⌘ or Ctrl in the
   other one. */
export type OpenAgent = (agent: InboxAgent, otherPane: boolean) => void;

/* A row's keyboard and pointer opening. DenseRow is a div, since a chip in
   it can take focus, so the row takes a button's role and keys itself. */
function opens(open: (other: boolean) => void) {
  return {
    role: 'button',
    tabIndex: 0,
    onClick: (event: MouseEvent) => open(otherPane(event)),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      open(otherPane(event));
    },
  };
}

function rowTime(t: Translate, row: Pick<AgentRowView, 'agent' | 'time'>, now: number, locale: string): string {
  const since = row.agent.state_since;
  return row.time === 'waiting' || row.time === 'running' || row.time === 'idle' ? duration(t, since, now) : dayLabel(since, now, locale);
}

/* The states a row reads in the Agents list's words (stateWord). */
const AGENT_LIST_WORDS: Readonly<Record<Exclude<AgentRowState['kind'], 'signed_off' | 'done' | 'unknown'>, string>> = {
  waiting: 'state.needs_you', waiting_elsewhere: 'state.waiting', working: 'state.working', failed: 'state.failed',
  stopped: 'state.stopped', idle: 'state.idle',
};

/* The row's state in words: "Waiting on you", "Waiting", "Working",
   "Failed", "Stopped" and "Idle" as the Agents list words them, "Signed off
   2:16 PM" as the agent page's Sign-off step words it (the day, not the
   time, once the sign-off is older than today), and "Ended", as the row's
   group bar reads. A row whose state waits on the history reads nothing. */
function stateWords(t: Translate, agentsT: Translate, factoryT: Translate, state: AgentRowState, now: number, locale: string): string {
  switch (state.kind) {
    case 'signed_off': return factoryT('agent.signOffStep.signedOff', { time: dayLabel(state.at, now, locale) });
    case 'done': return agentsT('state.ended');
    case 'unknown': return '';
    default: return agentsT(AGENT_LIST_WORDS[state.kind]);
  }
}

/* Each group bar's name: the Agents list's group words, Ended included,
   since an agent ends and only a work item or a step is done. */
function groupName(t: Translate, group: AgentGroup): string {
  return t('groups.' + group, { ns: 'factoryAgents' });
}

/* An agent's time names its end Ended, as its state does; Done names a
   work item's or a part's, so a part's row keeps it. */
function agentTimeKind(time: AgentRowView['time']): PartTimeKind {
  return time === 'done' ? 'ended' : time;
}

/* A row's name for a screen reader: the agent, the words its chips show,
   its state and its time, in the row's order, such as "Build · Claude Code ·
   Opus 5.5 · Xhigh · Ultracode · 1 ask · Waiting on you · Waiting 2 min". */
function rowLabel(t: Translate, factoryT: Translate, row: Omit<AgentRowView, 'parts'>, words: { title: string; state: string; picks: string | null; time: string }): string {
  const { agent } = row;
  const effort = agent.harness !== 'anton' && agent.pick?.effort ? effortLabel(agent.pick.effort) : null;
  const ultracode = agent.harness === 'claude_code' && agent.pick?.ultracode === true ? t('fields.ultracode') : null;
  const mode = agent.permission_mode;
  const access = agent.harness === 'codex_engine' && mode && isPermissionMode(mode) ? PERMISSION_LABELS[mode] : null;
  const asks = row.asks > 0 ? factoryT('parts.asks', { count: row.asks }) : null;
  return [words.title, words.picks, effort, ultracode, access, asks, words.state, factoryT('parts.time.' + agentTimeKind(row.time), { value: words.time })]
    .filter(Boolean).join(' · ');
}

/* A part's time, as its row's time, but a part that ended or stopped
   today reads the clock alone ("10:24 AM"), as the parts under Build are a
   day's work. */
function partTime(t: Translate, row: PartRowView, now: number, locale: string): string {
  const since = row.agent.state_since;
  const today = new Date(since).toDateString() === new Date(now).toDateString();
  return row.time !== 'waiting' && row.time !== 'running' && row.time !== 'idle' && today ? clockTime(since, locale) : rowTime(t, row, now, locale);
}

/* A part's row's name for a screen reader, in the row's order, such as
   "Build c · NW-142 · Log each retry with its wait · Medium · Stopped · 2
   tests fail on a 503 · Stopped 10:24 AM". */
function partRowLabel(factoryT: Translate, row: PartRowView, words: { title: string; state: string; time: string }): string {
  const { agent } = row;
  const effort = agent.pick?.effort ? effortLabel(agent.pick.effort) : null;
  const asks = row.asks > 0 ? factoryT('parts.asks', { count: row.asks }) : null;
  return [words.title, row.part?.ticket_ref, row.part?.behavior, effort, asks, words.state, row.failure,
    factoryT('parts.time.' + row.time, { value: words.time })].filter(Boolean).join(' · ');
}

/* Run again on a stopped part's row: Start again on the part's agent, as its
   page's Start again does, so the agent starts its part afresh. A click
   keeps the button off until the new launch reaches the row, and a refusal
   says why beside it. The row's own click and keys never take it. */
function RunAgain({ agent }: { agent: InboxAgent }) {
  const { t } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const startAgain = useRelaunch(agent.session_id, agent.launch_seq ?? undefined, 'startAgain', stoppedStartAgain(agent));
  return <>
    {startAgain.failed && <span className="factory-wi-part__refusal" role="alert">{startAgainFailedLine(startAgain, factoryT)}</span>}
    <Button size="xs" className="factory-wi-part__run-again" disabled={startAgain.pending}
      onClick={event => { event.stopPropagation(); void startAgain.relaunch(); }}>{t('partRow.runAgain')}</Button>
  </>;
}

/* A part's row under the agent that split the work: its dot, "Build a", its
   state and time, then a line with its sub-issue, its behavior and its
   effort, and while it is stopped, why, and Run again. */
function PartRow({ row, onOpenAgent }: { row: PartRowView; onOpenAgent: OpenAgent }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { t: agentsT } = useTranslation('factoryAgents');
  const { t: factoryT } = useTranslation('factory');
  const now = useNow();
  const locale = i18n.language;
  const { agent, part } = row;
  const title = t('partRow.name', { agent: agentTitle(t, agent), label: row.label });
  const state = stateWords(t, agentsT, factoryT, row.state, now, locale);
  const time = partTime(t, row, now, locale);
  const ticket = part?.ticket_ref ?? null;
  const line: ReactNode = (ticket || part?.behavior) && <span className="factory-wi-part__line">
    {ticket && <span className="factory-wi-part__ticket">{ticket}</span>}{part?.behavior}
  </span>;
  /* With a sub-issue leading the line, the reason and Run again break onto
     a line of their own. */
  const stopped: ReactNode = (row.failure || row.runAgain) && <>
    {ticket && <span className="factory-wi-part__break" aria-hidden="true" />}
    {row.failure && <span className="factory-wi-part__failure">{row.failure}</span>}
    {row.runAgain && <RunAgain key={agent.launch_seq ?? 0} agent={agent} />}
  </>;
  const chips = [line, <EffortChip harness={agent.harness} level={agent.pick?.effort} />, stopped] as const;
  return <DenseRow className="factory-wi-agent factory-wi-part" state={row.dot} name={title} chips={chips}
    action={<span className="factory-wi-agent__state" data-state={row.state.kind} title={state || undefined}>{state}</span>}
    time={<PartTime kind={row.time} value={time} title={dateTitle(agent.state_since, locale)} />}
    aria-label={partRowLabel(factoryT, row, { title, state, time })} {...opens(other => onOpenAgent(agent, other))} />;
}

function AgentRow({ row, models, onOpenAgent }: {
  row: AgentRowView;
  models: readonly ModelPickerSource[] | undefined;
  onOpenAgent: OpenAgent;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { t: agentsT } = useTranslation('factoryAgents');
  const { t: factoryT } = useTranslation('factory');
  const now = useNow();
  const locale = i18n.language;
  const { agent } = row;
  const title = agentTitle(t, agent);
  const state = stateWords(t, agentsT, factoryT, row.state, now, locale);
  const picks = harnessModel(agentsT, agent, models);
  const harness = agent.harness;
  const chips = [
    picks && <PropertyChip icon={SquareTerminal}>{picks}</PropertyChip>,
    <EffortChip harness={harness} level={agent.pick?.effort} />,
    harness === 'codex_engine' ? <AccessChip harness={harness} mode={agent.permission_mode} />
      : <UltracodeChip harness={harness} on={agent.pick?.ultracode === true} />,
    <AttentionChip count={row.asks} />,
  ] as const;
  const time = rowTime(t, row, now, locale);
  /* The state sits in the slot before the time column, so it starts at the
     same place on every row. Its title holds the words whole, which a long
     translation cuts, such as Portuguese's "Aprovado 30 de dez. de 2025",
     and for a sign-off its full date and time under them. */
  return <DenseRow className="factory-wi-agent" state={row.dot} name={title} chips={chips}
    action={<span className="factory-wi-agent__state" data-state={row.state.kind}
      title={row.state.kind === 'signed_off' ? `${state}\n${dateTitle(row.state.at, locale)}` : state || undefined}>{state}</span>}
    time={<PartTime kind={agentTimeKind(row.time)} value={time} title={dateTitle(agent.state_since, locale)} />}
    aria-label={rowLabel(t, factoryT, row, { title, state, picks, time })} {...opens(other => onOpenAgent(agent, other))} />;
}

export interface WorkItemAgentsProps {
  groups: AgentGroupView[];
  /* Cowork's composer catalog, which names an Anton agent's model. */
  models: readonly ModelPickerSource[] | undefined;
  onOpenAgent: OpenAgent;
}

export function WorkItemAgents({ groups, models, onOpenAgent }: WorkItemAgentsProps) {
  const { t } = useTranslation('factoryInbox');
  const folds = useGroupFolds<AgentGroup>();
  const id = useId();
  if (groups.length === 0) return null;
  return <section className="factory-wi-agents" aria-label={t('fields.agents')}>
    {groups.map(({ group, dot, rows }) => {
      const folded = folds.isFolded(group);
      const controls = id + group;
      return <div key={group} className="factory-wi-group">
        <GroupBar state={dot} name={groupName(t, group)} shown={rows.length} total={rows.length}
          folded={folded} onToggle={() => folds.toggle(group)} controls={controls} />
        <div id={controls} hidden={folded}>
          {rows.map(row => [
            <AgentRow key={row.agent.session_id} row={row} models={models} onOpenAgent={onOpenAgent} />,
            ...row.parts.map(part => <PartRow key={part.agent.session_id} row={part} onOpenAgent={onOpenAgent} />),
          ])}
        </div>
      </div>;
    })}
  </section>;
}
