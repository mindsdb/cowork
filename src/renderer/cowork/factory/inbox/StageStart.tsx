import { useState } from 'react';
import { makesBranch } from '../../../../shared/factory-branch';
import type { FlowAgent } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Meter from '../../components/ui/Meter';
import { MoreMenu } from '../../components/ui/MoreMenu';
import { repositoryName } from '../asks/repositoryName';
import { StateDot } from '../parts';
import { progressBeforeRun, type BranchProgress, type RepositoryProgress } from '../start/branchProgress';
import { useBranchRunServed } from '../start/branchRun';
import { startFailed, startWaits, type HandoffStart } from '../start/handoffStart';
import { startEndLine } from '../start/startEndWords';
import { useBranchProgress } from '../start/useBranchProgress';
import { startMayQueue, type InboxAgent, type InboxEntry } from './inboxModel';
import { workDot, workWordKey } from './stageState';
import './stage-start.css';

/*
 * The next agent's start on the work item page's stage row: "● Build ·
 * Working · Checking 3 repositories" with one line for each repository, from
 * the click to the launch, or "● Build · Needs you" and why, once the start
 * ended without its agent. A start that the window's sender makes again by
 * itself reads "Waiting" and what it waits on.
 */

export interface StageStart {
  readonly start: HandoffStart;
  /* How far the branch step has got in each repository, or null for a start
     that makes no branch, and where no read can say. */
  readonly progress: BranchProgress | null;
  /* How many repositories get their branch in this start, or null where the
     work item doesn't say: before the page has read its repositories, and for
     one that names none, whose start takes its project's only one. */
  readonly branches: number | null;
}

/* What the stage row shows of the next agent's start, and what the cards under
   it know of it (StageStartContext). */
export interface StageRowStart {
  readonly shown: StageStart | null;
  /* The start whose agent is the work item's current one by now. The ask it
     answered can stay in the page a moment longer, and its row, which offers
     that start again, waits hidden until it leaves. Null for an ask that is
     open again. */
  readonly joined: HandoffStart | null;
}

/**
 * The start the stage row shows. `starting` is the agent whose launch answered
 * and that joins with the next read (useStartingAgent), so the row keeps its
 * last start until then. `agent` is the work item's current one.
 */
export function useStageStart(entry: InboxEntry, starting: FlowAgent | null, agent: InboxAgent | undefined): StageRowStart {
  const { item, asks } = entry;
  const current = startMayQueue(entry) ? undefined : entry.start;
  /* The work item's last start here, and its current agent as that start began. */
  const [begun, setBegun] = useState<{ start: HandoffStart; session: string | undefined } | null>(null);
  if (current && current !== begun?.start) setBegun({ start: current, session: begun?.start.id === current.id ? begun.session : agent?.session_id });
  const last = begun?.start ?? null;
  const start = current ?? (starting !== null && last?.end === null && last.agent === starting ? last : null);
  const running = start !== null && start.end === null && makesBranch(start.agent, item.work_kind) ? start : null;
  /* The count holds as the start began. The work item records the branches
     while the agent still launches, and the lines stay until it joins. */
  const without = item.repositories?.length ? item.repositories.filter(repository => repository.branch_created_at === null).length : null;
  const [counted, setCounted] = useState<{ id: string; branches: number | null } | null>(null);
  if (running && item.repositories && counted?.id !== running.id) setCounted({ id: running.id, branches: without });
  const branches = running === null ? 0 : counted?.id === running.id ? counted.branches : without;
  const read = useBranchProgress(item.id, branches === 0 ? null : running);
  /* A sidecar that can't say how far it got leaves no line that never moves. */
  const served = useBranchRunServed();
  const progress = read ?? (running && served ? progressBeforeRun(item.repositories ?? []) : null);
  /* An agent that runs again starts on its own stage, so only another session has joined. */
  const joined = !start && last?.end === null && last.agent === agent?.flow_agent && begun?.session !== agent.session_id && !asks.some(ask => last.answers.includes(ask.ask_id)) ? last : null;
  return { shown: start && { start, progress, branches }, joined };
}

/* The first line of a running start: the furthest step any repository has
   reached, and nothing for a start that makes no branch. */
function useRunningLine({ progress, branches }: StageStart): string | null {
  const { t } = useTranslation('factory');
  if (progress) return t('agentStart.' + progress.step, { count: progress.count });
  return branches ? t('agentStart.checking', { count: branches }) : null;
}

/** The state of the start's stage: `idle` while the start only waits. */
export function startState({ end }: HandoffStart): 'working' | 'needs_you' | 'idle' {
  return !end ? 'working' : startWaits(end) ? 'idle' : 'needs_you';
}

/** The row's words. */
export function StartWords({ shown }: { shown: StageStart }) {
  const { t } = useTranslation('factoryInbox');
  const { t: factory } = useTranslation('factory');
  const { agent, harness, end } = shown.start;
  const name = t('agents.' + agent);
  const running = useRunningLine(shown);
  const line = end ? startEndLine(end, name, harness, factory) : running;
  const state = startState(shown.start);
  return <p className="factory-stage-row__words">
    <StateDot state={workDot(state)} />
    <b className="factory-stage-row__stage">{name}</b>
    <Separator /><span className="factory-stage-row__state">{state === 'idle' ? factory('agentStart.phase.waiting') : t(workWordKey(state))}</span>
    {line && <><Separator /><span key={state} className="factory-stage-start__line" data-failed={end && startFailed(end) ? '' : undefined}
      role={state === 'needs_you' ? 'alert' : undefined} title={line}>{line}</span></>}
  </p>;
}

function Separator() {
  return <span className="factory-stage-row__sep" aria-hidden="true">·</span>;
}

/** The ⋯ menu of a running start, whose Not now is off until the start ends. */
export function StartMenu({ agent }: { agent: FlowAgent }) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  return <MoreMenu items={[{ id: 'not-now', label: t('handoff.notNow'), disabled: true, onClick: () => {},
    offReason: t('agentStart.offWhile', { agent: inbox('agents.' + agent) }) }]} />;
}

/** One line for each repository of a running start: its name, a thin bar and
 * the step it is at. The lines past the fifth scroll. */
export function StartRepositories({ shown: { start, progress }, item }: { shown: StageStart; item: InboxEntry['item'] }) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  if (!progress) return null;
  const names = progress.repositories.map(({ repo }) => repo);
  const phaseWords = ({ phase, resource_id }: RepositoryProgress) => {
    const branch = item.repositories?.find(repository => repository.resource_id === resource_id)?.base_branch;
    if (phase !== 'fetching') return t('agentStart.phase.' + phase);
    return branch ? t('agentStart.phase.fetching', { branch }) : t('agentStart.phase.fetchingBase');
  };
  return <ul className="factory-stage-start__repositories" aria-label={t('agentStart.repositories', { agent: inbox('agents.' + start.agent) })}>
    {progress.repositories.map(repository => {
      const name = repositoryName(repository.repo, names);
      const words = phaseWords(repository);
      return <li key={repository.resource_id}>
        <span className="factory-stage-start__name" title={repository.repo}>{name}</span>
        {repository.bar === null ? <span /> : <Meter value={repository.bar} label={t('agentStart.meter', { repo: name, phase: words })} className="h-1" />}
        <span className="factory-stage-start__phase" title={words}>{words}</span>
      </li>;
    })}
  </ul>;
}
