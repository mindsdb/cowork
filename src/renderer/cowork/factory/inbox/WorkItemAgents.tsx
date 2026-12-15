/*
 * A work item's agents, under one group bar per state that has agents, in the
 * Agents list's order. Each agent is one dense row: its state dot, its name
 * and its current step, then its harness and model, its effort, Ultracode or
 * its access mode, and its open asks as chips, and its time in state. Each
 * finding it wrote on the work item sits under it, newest first, on a tree
 * line from its dot. A row opens the agent's page, on its Terminal for a
 * Claude Code agent, and a finding opens in the reader; with ⌘ or Ctrl
 * either opens in the other pane.
 */
import type { KeyboardEvent, MouseEvent } from 'react';
import { useId } from 'react';
import { SquareTerminal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import type { StatusTone } from '../../components/collection/StatusDot';
import { effortLabel } from '../../code/reasoning';
import { isPermissionMode, PERMISSION_LABELS } from '../../code/permissions';
import { Icon } from '../../components/ui/Icon';
import { GROUP_TONES } from '../agents/AgentRow';
import { agentTitle, harnessLabel } from '../agents/agentsLabels';
import { catalogModelName, modelName } from '../agent/agentPage';
import type { PageSummary } from '../library/pages';
import { AccessChip, AttentionChip, DenseRow, EffortChip, GroupBar, PartTime, PropertyChip, UltracodeChip, useGroupFolds } from '../parts';
import { PageGlyph } from '../parts/glyphs';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { ANTON_NAME, dayLabel, duration, stepWords, type Translate } from './inboxLabels';
import type { AgentGroup, InboxAgent } from './inboxModel';
import type { AgentGroupView, AgentRowView } from './workItemView';
import { useNow } from './useNow';

/* Done is green and Failed red; every other state takes its group's tone,
   as the Agents list's dots do. */
export function agentTone(agent: Pick<InboxAgent, 'state' | 'group'>): StatusTone {
  if (agent.state === 'done') return 'success';
  if (agent.state === 'failed') return 'danger';
  return GROUP_TONES[agent.group];
}

/* "Claude Code · Opus 5.5", or "Anton · Sonnet 5.5" in the composer's names,
   with no effort: the effort has its own chip. */
export function harnessModel(agentsT: Translate, agent: Pick<InboxAgent, 'harness' | 'pick'>, models: readonly ModelPickerSource[] | undefined):
  string | null {
  const model = agent.pick?.model;
  if (agent.harness === 'anton') return [ANTON_NAME, model ? catalogModelName(model, models) : null].filter(Boolean).join(' · ');
  return [agent.harness ? harnessLabel(agentsT, agent.harness) : null, model ? modelName(model) : null].filter(Boolean).join(' · ') || null;
}

/* How an open from the page lands: in this pane, or with ⌘ or Ctrl in the
   other one. */
export type OpenAgent = (agent: InboxAgent, otherPane: boolean) => void;
export type OpenFinding = (page: PageSummary, otherPane: boolean) => void;

function otherPane(event: MouseEvent | KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey;
}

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

function rowTime(t: Translate, row: AgentRowView, now: number, locale: string): string {
  const since = row.agent.state_since;
  return row.time === 'waiting' || row.time === 'running' || row.time === 'idle' ? duration(t, since, now) : dayLabel(since, now, locale);
}

/* "today", the weekday within the past week, else the date. */
export function findingDay(t: Translate, at: string, now: number, locale: string): string {
  return new Date(at).toDateString() === new Date(now).toDateString() ? t('workItemPage.today') : dayLabel(at, now, locale);
}

/* Each group bar's name: the Agents list's group words, except that Ended
   reads Done, since the sidecar files only `done` there. */
function groupName(t: Translate, group: AgentGroup): string {
  return group === 'ended' ? t('workItemPage.groupDone') : t('groups.' + group, { ns: 'factoryAgents' });
}

/* A row's name for a screen reader: the agent, its step, the words its chips
   show, and its time, such as "Build · Plan · Claude Code · Opus 5.5 ·
   Xhigh · Ultracode · 1 ask · Waiting 2 min". */
function rowLabel(t: Translate, factoryT: Translate, row: AgentRowView, words: { title: string; step: string | null; picks: string | null; time: string }): string {
  const { agent } = row;
  const effort = agent.harness !== 'anton' && agent.pick?.effort ? effortLabel(agent.pick.effort) : null;
  const ultracode = agent.harness === 'claude_code' && agent.pick?.ultracode === true ? t('fields.ultracode') : null;
  const mode = agent.permission_mode;
  const access = agent.harness === 'codex_engine' && mode && isPermissionMode(mode) ? PERMISSION_LABELS[mode] : null;
  const asks = row.asks > 0 ? factoryT('parts.asks', { count: row.asks }) : null;
  return [words.title, words.step, words.picks, effort, ultracode, access, asks, factoryT('parts.time.' + row.time, { value: words.time })]
    .filter(Boolean).join(' · ');
}

function AgentRow({ row, models, onOpenAgent, onOpenFinding }: {
  row: AgentRowView;
  models: readonly ModelPickerSource[] | undefined;
  onOpenAgent: OpenAgent;
  onOpenFinding: OpenFinding;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { t: agentsT } = useTranslation('factoryAgents');
  const { t: factoryT } = useTranslation('factory');
  const now = useNow();
  const locale = i18n.language;
  const { agent } = row;
  const title = agentTitle(t, agent);
  const step = row.step ? t('steps.' + row.step, { defaultValue: stepWords(row.step) }) : null;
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
  return <>
    <DenseRow className="factory-wi-agent" state={row.dot} name={title} context={step} chips={chips}
      time={<PartTime kind={row.time} value={time} />}
      aria-label={rowLabel(t, factoryT, row, { title, step, picks, time })} {...opens(other => onOpenAgent(agent, other))} />
    {/* A finding's icon, title and time sit in the dense row's line, which
        lays them out in one row, as DenseRow draws an agent's. */}
    {row.findings.map(page => <div key={page.page_id} className="factory-row factory-wi-finding" aria-label={page.title}
      {...opens(other => onOpenFinding(page, other))}>
      <div className="factory-row__line">
        <Icon of={PageGlyph} size={14} className="factory-wi-finding__icon" />
        <span className="factory-row__context factory-wi-finding__title">{page.title}</span>
        <span className="factory-row__time"><span className="factory-time">{findingDay(t, page.updated_at, now, locale)}</span></span>
      </div>
    </div>)}
  </>;
}

export interface WorkItemAgentsProps {
  groups: AgentGroupView[];
  /* Cowork's composer catalog, which names an Anton agent's model. */
  models: readonly ModelPickerSource[] | undefined;
  onOpenAgent: OpenAgent;
  onOpenFinding: OpenFinding;
}

export function WorkItemAgents({ groups, models, onOpenAgent, onOpenFinding }: WorkItemAgentsProps) {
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
          {rows.map(row => <AgentRow key={row.agent.session_id} row={row} models={models}
            onOpenAgent={onOpenAgent} onOpenFinding={onOpenFinding} />)}
        </div>
      </div>;
    })}
  </section>;
}
