// What a step row stands for, and whether clicking it opens something.
import { BROWSER_BADGE } from './browserSession';
import { BROWSER_ACTION_BADGE } from './browserSteps';
import { BROWSER_APPROVAL_BADGE } from './browserStepPrompt';
import { BROWSER_HANDOVER_BADGE } from './browserHandOverPrompt';

const OBJECT_BADGES = new Set(['Artifact', 'Skill', 'Connector']);
const BROWSER_BADGES = new Set([BROWSER_BADGE, BROWSER_ACTION_BADGE, BROWSER_APPROVAL_BADGE, BROWSER_HANDOVER_BADGE]);

/** A row for something the turn made (an artifact, a skill draft, a connector
 *  template). The same object also renders as a card under the answer. */
export function isObjectStep(step) {
  return OBJECT_BADGES.has(step?.badge);
}

/** A Browser step, a browser call, a turn's browser row or a browser step the
 *  person answered: it opens its browser in the pane. */
export function opensBrowserPane(step) {
  return BROWSER_BADGES.has(step?.badge);
}

/** Whether clicking the row opens something: its browser, the object it made,
 *  or the scratchpad / tool call behind it. Memory and compaction rows have
 *  nothing to inspect, and a connector template is only its card. */
export function isActivatableStep(step) {
  return !!step && (
    !!step._isScratchpad || !!step._isToolCall || step.badge === 'ToolProgress'
    || step.badge === 'Artifact' || step.badge === 'Skill' || opensBrowserPane(step)
  );
}
