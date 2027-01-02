/*
 * A work item's progress on its Inbox row: one bar segment per agent of its
 * kind of work, then the current agent and its step, with Build's parts
 * count. The side bar's groups and Work items draw the same line. A side bar
 * row that waits on the user passes what it waits for, which takes the
 * step's place; the step then moves into the bar's tooltip. One whose agent
 * pauses or paused passes that, and its word takes the step's place in the
 * label, "Build · Pausing", and the state's in the tooltip.
 */
import type { ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import './progress.css';
import { agentChipKey, type PauseWord } from './agentControl';
import { barLabel, progressLabel, type Translate } from './inboxLabels';
import type { InboxEntry } from './inboxModel';

/* Whether the row draws a progress line: a bar, a label, or both. */
export function showsProgress(t: Translate, entry: InboxEntry): boolean {
  return entry.progress.segments.length > 0 || progressLabel(t, entry) !== null;
}

/** What a row waits for, shown in the step's place: its words, and their plain text for the tooltip. */
export interface WaitLine {
  content: ReactNode;
  text: string;
}

export function ProgressLine({ entry, wait, pause = null }: { entry: InboxEntry; wait?: WaitLine | null; pause?: PauseWord | null }) {
  const { t } = useTranslation('factoryInbox');
  if (!showsProgress(t, entry) && !wait) return null;
  const { segments } = entry.progress;
  const label = progressLabel(t, entry, pause && t(agentChipKey(pause)));
  const states = segments.length > 0 ? barLabel(t, entry.progress, pause) : null;
  /* With the wait line in the step's place, the bar names the agent and step on hover, and says it to a screen reader. */
  const bar = states && wait && label ? t('progress.barWithStep', { step: label, states }) : states;
  /* With no bar to hover, as on a step outside its kind, the wait line's tooltip names the step before what the row
     waits for, and a screen reader hears the same words in place of the line. */
  const stepWithWait = wait && label && !states ? t('progress.barWithStep', { step: label, states: wait.text }) : null;
  return <span className="factory-progress" data-progress-line="">
    {bar && <span className="factory-progress-bar" role="img" aria-label={bar} title={wait && label ? label : bar}>
      {segments.map(segment => <i key={segment.agent} data-state={segment.state} />)}
    </span>}
    {stepWithWait && <span className="sr-only">{stepWithWait}</span>}
    {wait
      ? <span className="factory-progress-wait" data-wait-line="" title={stepWithWait ?? wait.text}
        aria-hidden={stepWithWait ? true : undefined}>{wait.content}</span>
      : label && <span className="factory-progress-label" title={label}>{label}</span>}
  </span>;
}
