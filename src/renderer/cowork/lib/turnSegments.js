// Split one assistant turn into render segments around its ask_user
// questions, so work done after an answer renders below that answer's card
// instead of above it (ENG-2981). Pure: same steps in, same segments out.
//
// `expired` is derived PER QUESTION, not per conversation. Conversation-level
// liveness ("this chat has something in flight") is the wrong granularity: it
// renders an unanswered card from an EARLIER turn with live buttons for as long
// as any new stream runs on the same conversation, and clicking it 404s — which
// then retires whatever question the new turn is actually blocked on.
//
// Two rules:
//   - an answered question is never expired; the card renders its outcome, and
//     the generic "no longer active" line would be noise on top of it
//   - only the LAST unanswered question of a LIVE turn can still be answered
//
// That last rule leans on an invariant owned by anton, not by this repo: the
// `ask_user` tool blocks the turn, so anton never publishes a second question
// while one is outstanding, and it always retires the outstanding one (answer,
// cancel, or the server's 300 s timeout) before the turn ends. This repo can
// neither see nor enforce that cross-repo contract, so an earlier unanswered
// card is treated as expired rather than trusted to still be answerable.
//
// `reopenable` marks a finished turn the user can still reply to (the latest
// one, with nothing in flight). Its last question is `reopened` when it timed
// out or was never retired: anton ends the turn instead of guessing, so the
// answer goes out as a normal message. Only `ask:` questions reopen. A refused
// write approval (`write:`) or limit hand-back (`limit:`) stays closed, so a
// late Approve can't arrive as text the model reads as approval. A question
// the user skipped stays closed too.
//
// `reply` is the user message that followed a finished turn. It answered that
// turn's open question, so the card shows it as the answer rather than the
// timeout: a pick from the card arrives as its option labels, anything else as
// typed text. The reply is only text, so the picks are read back from it: a
// single-select reply must be one whole label, and a multi-select reply must
// split into labels exactly one way. Anything ambiguous shows as typed text
// rather than highlighting options the user may not have picked.
//
// A tool's message to the user (a `Message` step) is a boundary too: it renders
// as an agent message between the work before and after it. So is a picture
// generate_image wrote (an `Image` step, ENG-4024): it shows where it was made,
// not folded into the steps around it. So is a message the person added to the
// running task (an `Addon` step, ENG-4194): it renders as their own row at the
// point it joined.
//
// An answered held browser step is not a boundary: its card folds into the
// turn's steps as one line, "Browser action approved" or "cancelled", with the
// step's site and action (lib/browserStepPrompt.js). An answered click by
// position's card, the app's own approval, shows nothing. So is a browser
// hand-over's card once handed back or stopped: "Handed back — continued",
// with its site and reason (lib/browserHandOverPrompt.js). One left with the
// person stays a card while it is the last question of the running turn or
// of the latest turn they can reply to.

import { isPositionClickCard } from './browserApproval';
import { answeredBrowserStep } from './browserStepPrompt';
import { answeredHandOverStep } from './browserHandOverPrompt';

const isQuestion = (step) => step?.badge === 'AskUser';

/**
 * The question the person can still answer: the turn's last question, an
 * `ask:` one, unanswered or timed out, since an `ask:` question keeps taking
 * a reply after the turn ends. Other question cards (a browser step, a limit)
 * close with the turn. Null when there is none. Shared by the chat (below)
 * and Home's finished tasks (lib/finishedTasks).
 */
export function openQuestionOf(steps) {
  const list = Array.isArray(steps) ? steps : [];
  let last = null;
  for (const step of list) if (isQuestion(step)) last = step;
  if (!last || !String(last.data?.question_id || '').startsWith('ask:')) return null;
  return !last.data.answer || last.data.answer.status === 'timeout' ? last : null;
}
const isMessage = (step) => step?.badge === 'Message';
const isImage = (step) => step?.badge === 'Image';
const isAddon = (step) => step?.badge === 'Addon';

/**
 * Returns, in event order:
 *   { kind: 'steps', key, steps, startedAt, endedAt? }
 *   { kind: 'question', key, step, expired, reopened, lateAnswer }
 *   { kind: 'message', key, step }
 *   { kind: 'image', key, step }
 *   { kind: 'addon', key, step }
 * Always starts and ends with a steps segment, and puts one (possibly empty)
 * between any two boundaries (questions, messages, images or addons), so
 * callers can always pick the live one.
 */
export function splitTurnSegments(steps, { startedAt = null, endedAt = null, conversationLive = false, reopenable = false, reply = null } = {}) {
  const list = Array.isArray(steps) ? steps : [];
  let lastUnansweredId = null;
  let lastQuestion = null;
  for (const step of list) {
    if (!isQuestion(step)) continue;
    lastQuestion = step;
    if (!step.data?.answer) lastUnansweredId = step.id;
  }
  const openQuestion = openQuestionOf(list);
  const openId = openQuestion ? openQuestion.id : null;
  const reopenedId = reopenable ? openId : null;
  const lateAnswer = openId && reply ? replyAsAnswer(openQuestion.data, reply) : null;

  const segments = [];
  // Work after a question starts when the user answered it; without an
  // answer time, when its first step started. The first segment keeps the
  // turn's own start.
  const pushSteps = (seg) => {
    if (segments.length > 0 && seg.startedAt == null) seg.startedAt = seg.steps[0]?.startedAt ?? null;
    segments.push(seg);
  };
  let current = { kind: 'steps', key: 'seg-0', steps: [], startedAt };
  for (const step of list) {
    // An answered position card was the app's own approval: nothing to show.
    if (isQuestion(step) && step.data?.answer && isPositionClickCard(step.data)) continue;
    const handOver = answeredHandOverStep(step, {
      stillTheirs: step === lastQuestion && (conversationLive || reopenable),
    });
    if (handOver) {
      current.steps.push(handOver);
      continue;
    }
    const browserStep = answeredBrowserStep(step);
    if (browserStep) {
      current.steps.push(browserStep);
      continue;
    }
    if (!isQuestion(step) && !isMessage(step) && !isImage(step) && !isAddon(step)) {
      current.steps.push(step);
      continue;
    }
    pushSteps(current);
    if (isAddon(step)) segments.push({ kind: 'addon', key: step.id, step });
    else segments.push(isMessage(step) || isImage(step)
      ? { kind: isImage(step) ? 'image' : 'message', key: step.id, step }
      : {
        kind: 'question',
        key: step.id,
        step,
        expired: step.id !== reopenedId
          && !step.data?.answer && !(conversationLive && step.id === lastUnansweredId),
        reopened: step.id === reopenedId,
        lateAnswer: step.id === openId ? lateAnswer : null,
      });
    current = { kind: 'steps', key: `seg-${segments.length}`, steps: [], startedAt: step.completedAt ?? null };
  }
  // The last block ends with the turn, so its time covers the answer too.
  pushSteps({ ...current, endedAt });
  return segments;
}

function replyAsAnswer({ options, select }, reply) {
  const byLabel = new Map((options || []).map((o) => [o.label || o.value, o.value]));
  const values = select === 'many' ? onlySplit(reply, byLabel) : byLabel.has(reply) && [byLabel.get(reply)];
  return values
    ? { status: 'answered', values, text: '' }
    : { status: 'answered', values: [], text: reply };
}

// The values `reply` names when it splits into ", "-joined labels exactly one
// way, else null. Labels may themselves contain ", ".
function onlySplit(reply, byLabel) {
  const found = [];
  const walk = (rest, values) => {
    if (found.length > 1) return;
    for (const [label, value] of byLabel) {
      if (rest === label) found.push([...values, value]);
      else if (rest.startsWith(`${label}, `)) walk(rest.slice(label.length + 2), [...values, value]);
    }
  };
  walk(reply, []);
  return found.length === 1 ? found[0] : null;
}

/**
 * Index of the steps segment that carries a live turn's in-flight header.
 * While the last question waits on the user, the header stays above its card
 * (the segment right before it) so nothing renders below a pending card; once
 * it is answered — or timed out / cancelled, which also sets `answer` — the
 * header moves to the last segment, below the card.
 */
export function liveSegmentIndex(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return -1;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (segments[i].kind !== 'question') continue;
    return segments[i].step.data?.answer ? segments.length - 1 : i - 1;
  }
  return segments.length - 1;
}
