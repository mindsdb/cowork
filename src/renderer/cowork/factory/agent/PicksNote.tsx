/*
 * The one line that says where a Claude Code agent's picks stand: under its
 * Terminal and under its Chat's box, on its own page and on its work item's.
 * The page's one useRunningPicks decides it, so both places say the same.
 */
import { useTranslation } from '../../../lib/i18n';
import { cn } from '../../lib/cn';
import { effortLabel } from '../../code/reasoning';
import { modelName, planRestartingLine } from './agentPage';
import { PICKS_FAILURE_LINES, type Picks, type PicksNoteState } from './useRunningPicks';
import './agent-picks.css';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/* "Opus 5.5 · High · Ultracode", for the picks the agent restarts on. */
function picksText(picks: Picks, t: Translate): string {
  return [
    picks.model ? modelName(picks.model) : t('startBox.defaultModel'),
    picks.effort ? effortLabel(picks.effort) : t('startBox.defaultEffort'),
    picks.ultracode ? t('startBox.ultracode') : null,
  ].filter(Boolean).join(' · ');
}

function noteText(note: PicksNoteState, agent: string, t: Translate): string {
  switch (note.kind) {
    case 'restarting': return note.plan ? planRestartingLine(t, agent, note.plan) : t('agent.picks.restarting', { agent });
    case 'held': return t('agent.chatView.composer.picksHeld', { agent });
    case 'failed': return t(PICKS_FAILURE_LINES[note.failure], { agent });
    case 'waiting': return t(note.turnOpen ? 'agent.picks.waitingTurn' : 'agent.picks.waitingRest', { agent, picks: picksText(note.picks, t) });
    case 'resume': return t('agent.chatView.composer.nextResume', { agent });
  }
}

export function PicksNote({ agentName, note }: { agentName: string; note: PicksNoteState | null }) {
  const { t } = useTranslation('factory');
  if (!note) return null;
  return <p role="status" className={cn('factory-agent-picks__note', note.kind === 'failed' && 'is-failed')}>{noteText(note, agentName, t)}</p>;
}
