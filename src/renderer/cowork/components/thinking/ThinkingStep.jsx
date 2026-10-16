// One row inside the expanded ThinkingBlock. This file is Cowork's adapter
// onto the shared StepRow: it turns a responseStreamAdapter step into row
// props and leaves the drawing to StepRow (shared with Code Mode).
//
// Click handling is delegated via onActivate; the block passes it only to
// rows that open something (see isActivatableStep in lib/stepTargets.js).

import clsx from 'clsx';
import { StepRow } from '../steps/StepRow';
import { useTypedText } from './FirstTake';
import { stepDisplayLabel } from '../../lib/responseStreamAdapter';
import i18n, { useTranslation } from '../../../lib/i18n';
import { MarkdownContent } from '../markdown/MarkdownContent';
import { BROWSER_APPROVAL_BADGE } from '../../lib/browserStepPrompt';
import { BROWSER_HANDOVER_BADGE } from '../../lib/browserHandOverPrompt';
import BrowserStepPills from '../BrowserStepPills';

// Rows that mark a moment rather than timed work, which always read "0s", and
// a tool's step line: fullstack generation runs steps in parallel, so "time
// until the next line" is not how long the step took (ENG-2981).
const UNTIMED_BADGES = new Set(['ToolProgress', 'Artifact', 'Skill', 'Connector', 'Compaction']);

function formatStepDuration(startedAt, completedAt) {
  if (!startedAt || !completedAt) return null;
  const seconds = Math.floor((completedAt - startedAt) / 1000);
  if (seconds < 60) return i18n.t('duration.seconds', { ns: 'chat', seconds });
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return i18n.t('duration.minutesSeconds', { ns: 'chat', minutes: m, seconds: s });
}

// The opening Note's stand-in phrase types out like streamed text would.
function TypedStandIn({ text }) {
  return useTypedText(text);
}

/** A live Note's text with its half-written markers settled, so it never
 *  shows raw markdown mid-stream (ENG-4195). MarkdownContent's
 *  `complete={false}` only fades words in; a `**bold` whose closing `**`
 *  hasn't arrived would otherwise read as literal asterisks until it does.
 *  An open code fence or code span is closed, an open `**` is closed (or
 *  dropped when nothing follows it yet), and a lone trailing `*` (the first
 *  half of a `**`) is dropped. */
export function settleLiveNote(text) {
  const src = String(text || '').trimEnd();
  if (((src.match(/^[ \t]*```/gm) || []).length) % 2) return `${src}\n\`\`\``;
  // Code blocks and code spans hold their asterisks as code: leave them out.
  const prose = src.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  if (((prose.match(/`/g) || []).length) % 2) {
    return src.endsWith('`') ? src.slice(0, -1).trimEnd() : `${src}\``;
  }
  if (((prose.match(/\*\*/g) || []).length) % 2) {
    return src.endsWith('**') ? src.slice(0, -2).trimEnd() : `${src}**`;
  }
  if (/(^|[^*])\*$/.test(src)) return src.slice(0, -1).trimEnd();
  return src;
}

// A Note is Anton's own text between steps (ENG-3554), written in markdown:
// render it at the step rows' size, in the row's colour (ENG-4195). A live
// Note streams with `complete={false}` and its open markers settled.
function NoteText({ text, live }) {
  return (
    <div className={clsx('min-w-0', live ? 'text-ink' : 'text-ink-3')}>
      <MarkdownContent
        text={live ? settleLiveNote(text) : text}
        size="steps"
        complete={!live}
        isAssistant
        softBreaks
        enableForms={false}
        enableCharts={false}
      />
    </div>
  );
}

/** Map a thinking step onto the shared step status vocabulary.
 *  A killed cell failed; a cell or tool that ended with an error is
 *  `recovered`, because the agent usually retries and moves on. */
export function thinkingStepStatus(step, t) {
  if (step?.status === 'in_progress') return { status: 'running' };
  if (step?.cellStatus === 'timeout') {
    return {
      status: 'failed',
      label: t('thinking.cellTimedOut'),
      title: t('thinking.cellTimedOutTitle'),
    };
  }
  if (step?.cellStatus === 'error') return { status: 'recovered', title: t('thinking.cellErrorTitle') };
  return { status: 'done' };
}

/** The duration shown on a settled row, or null. */
export function thinkingStepDuration(step) {
  if (!step || step.status === 'in_progress' || UNTIMED_BADGES.has(step.badge)) return null;
  return formatStepDuration(step.startedAt, step.completedAt);
}

/** A browser step's pills after its label: the site and action of a held step
 *  the person answered, or the site and reason of a hand-over that ended. */
function stepPills(step) {
  if (step.badge === BROWSER_APPROVAL_BADGE && step.data?.pills) {
    return <BrowserStepPills pills={step.data.pills} size="xs" className="shrink" />;
  }
  if (step.badge === BROWSER_HANDOVER_BADGE && step.data?.reason) {
    const site = step.data.site || '';
    return <BrowserStepPills pills={{ url: site, site, action: step.data.reason }} size="xs" className="shrink" />;
  }
  return null;
}

export function ThinkingStep({
  step,
  isFirst = false,
  isLast = false,
  onActivate,
}) {
  const { t } = useTranslation('chat');
  const { status, label, title } = thinkingStepStatus(step, t);
  const isNote = step.badge === 'Note';
  return (
    <StepRow
      variant="timeline"
      icon={step.icon}
      target={step.standIn ? <TypedStandIn text={step.standIn} /> : step.label}
      title={stepDisplayLabel(step)}
      // A Note shows all of Anton's text rather than cutting it off
      // mid-thought; the colour is the row's, the size the steps'.
      wrap={isNote}
      content={isNote && !step.standIn ? <NoteText text={step.label} live={status === 'running'} /> : null}
      labelExtra={stepPills(step)}
      status={status}
      statusLabel={label}
      statusTitle={title}
      duration={thinkingStepDuration(step)}
      tag={step.badge === 'Skill' ? t('thinking.skillBadge') : step.badge === 'Artifact' ? t('thinking.artifactBadge') : undefined}
      first={isFirst}
      last={isLast}
      onActivate={onActivate ? () => onActivate(step) : undefined}
    />
  );
}
