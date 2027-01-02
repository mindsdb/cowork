/*
 * The state dot: 7px and round. Needs you is amber, Working cyan, Idle a dim
 * ink, Done green and Failed red. Stopped is the one hollow ring, so it never
 * reads as Idle's filled dot. Pausing and Paused draw the pause mark in the
 * dot's place, cyan and in the ink. With a label, a screen reader hears it from
 * visually hidden text; without one, the dot is hidden from it.
 */
import type { EntryStanding } from '../inbox/inboxModel';
import { cn } from '../../lib/cn';
import './parts.css';

export type DotState = 'needs_you' | 'working' | 'idle' | 'done' | 'stopped' | 'failed' | 'pausing' | 'paused';

const PAUSE_MARKS: ReadonlySet<DotState> = new Set(['pausing', 'paused']);

/* The dot for where a work item stands, which its group bar and its rows
   carry. A to-do has no agent yet, so it reads as idle; a dropped or
   combined work item is the hollow ring. */
const STANDING_DOTS: Readonly<Record<EntryStanding, DotState>> = {
  needs_you: 'needs_you', in_progress: 'working', idle: 'idle', todos: 'idle', done: 'done', dropped: 'stopped', combined: 'stopped',
};

export function standingDot(standing: EntryStanding): DotState {
  return STANDING_DOTS[standing];
}

/* Where a work item stands in words, as its own page's title row and its
   bar on the Agents list say it: a key of the `factoryInbox` catalog. */
const STANDING_WORDS: Readonly<Record<EntryStanding, string>> = {
  needs_you: 'groups.needsYou', in_progress: 'groups.inProgress', idle: 'groups.idle', todos: 'workItemPage.standing.todo',
  done: 'state.done', dropped: 'state.dropped', combined: 'state.combined',
};

export function standingWordsKey(standing: EntryStanding): string {
  return STANDING_WORDS[standing];
}

export interface StateDotProps {
  state: DotState;
  label?: string;
}

export function StateDot({ state, label }: StateDotProps) {
  return (
    <span className={cn('factory-dot', state === 'stopped' && 'factory-dot--hollow', PAUSE_MARKS.has(state) && 'factory-dot--pause')} data-state={state}
      aria-hidden={label ? undefined : true}>
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}
