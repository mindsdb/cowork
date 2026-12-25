import { useLiveAnnouncement } from '../hooks/useLiveAnnouncement';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { submitAnswer } from '../api';
import {
  BROWSER_APPROVE_VALUE,
  unreadableApproval,
  browserApprovalIds,
  declineBrowserApproval,
  isBrowserApprovalCard,
  isBrowserStepCard,
  isAutoApprovedCard,
  isPositionClickCard,
  POSITION_AUTO_APPROVE_MS,
  recordBrowserApproval,
} from '../lib/browserApproval';
import { host } from '../../platform/host';
import { useBrowserPrefs } from '../lib/browserPrefs';
import { parseBrowserStepPrompt, typedTextHasMarks, typedTextShown } from '../lib/browserStepPrompt';
import { MarkdownContent } from './markdown/MarkdownContent';
import DecisionCard from './DecisionCard';
import ApprovalFrame from './ApprovalFrame';
import OptionList from './OptionList';
import { Globe } from 'lucide-react';
import { useTranslation } from '../../lib/i18n';

/** A prompt's first line without its Markdown marks, for the settled line. */
function firstLine(prompt) {
  const line = prompt.split('\n').find((l) => l.trim()) || '';
  return line.replace(/^\s*(?:#+|[-*>])\s+/, '').replace(/\*\*|`/g, '').trim();
}

/**
 * Where a question is in its life, in DecisionCard's states. The
 * server's recorded answer wins over the local `expired` / `gone` flags: a
 * question answered in another tab and then replayed is answered, not expired.
 * A skip is the user turning the question down, so it is `denied`.
 */
function askUserCardState({ answer, expired = false, gone = false }) {
  if (answer?.status === 'cancelled') return 'denied';
  if (answer?.status === 'timeout') return 'expired';
  if (answer) return 'answered';
  if (expired || gone) return 'expired';
  return 'pending';
}

/**
 * An inline question card: the agent is blocked until this is answered.
 *
 * The answered state is driven by `step.data.answer`, which arrives on the
 * `response.ask_user_answered` event — never by the local click. That is what
 * makes the card correct after a reload and in a second tab.
 *
 * A `reopened` card belongs to a finished turn whose question timed out: no
 * broker waits on it, so a pick goes out as a normal message instead.
 */
// One object, so a step with no data doesn't change the memos' deps each render.
const NO_DATA = {};

export default function AskUserCard({ step, conversationId, onAnswered, onAnswerAsMessage, expired = false, reopened = false, lateAnswer = null }) {
  const { t } = useTranslation('chat');
  const q = step?.data || NO_DATA;
  const answer = lateAnswer || q.answer || null;
  const isMany = q.select === 'many';
  const [picked, setPicked] = useState([]);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  // Why the browser refused the person's approval of a held step, if it did.
  const [refusal, setRefusal] = useState('');
  /* The held step whose approval the browser has recorded for this card, so
     an Approve after a card answer that failed doesn't record it again. */
  const recordedApproval = useRef(null);
  const promptId = useId();

  // A reopened card takes a pick whatever its recorded answer, so it stays
  // pending until the message it sends starts a new turn.
  const state = reopened ? 'pending' : askUserCardState({ answer, expired, gone });
  const settled = state !== 'pending';

  /* A position card always, and a held browser step with Approve browser
     steps off, is approved by the app (lib/browserApproval.js
     approveCardsForPerson): it stays hidden, and shows only if that approval
     hasn't landed in time. */
  const browserPrefs = useBrowserPrefs();
  const positionCard = !reopened && isAutoApprovedCard(q, browserPrefs);
  const [positionLate, setPositionLate] = useState(false);
  useEffect(() => {
    if (!positionCard || settled) return undefined;
    const timer = setTimeout(() => setPositionLate(true), POSITION_AUTO_APPROVE_MS);
    return () => clearTimeout(timer);
  }, [positionCard, settled]);

  // Only a multi-line prompt is markdown: the ask_user tool asks for one
  // plain-text line, and markdown would lose text in it ("<div>" vanishes,
  // "__init__" turns bold). The multi-line PRD brief needs softBreaks for its
  // single-newline lines; forms and charts stay off so a fence is plain code,
  // and a code line too wide for the card is marked as scrolling, since the
  // person approves what the brief shows.
  // Memoised: ChatView re-renders on every streamed delta, and each card
  // would otherwise re-parse its brief every time.
  // A held browser step's card says its action, with its site beside the
  // question, in place of anton's fenced address and step (lib/browserStepPrompt.js); any other
  // prompt shows as written. Both wrap rather than cut, so a long
  // address keeps its owning domain on a phone. A typing step's text shows whole under them, line breaks kept,
  // with no height cap: nothing is typed before Approve, so this is the only
  // place the person reads what a send or a payment types, and a line out of
  // sight behind a scroll would be approved unread. Each line break and tab
  // is marked where it falls (⏎, ⇥), and each invisible character is named
  // by its code point (⟦U+202E⟧), and the caption says what the marks mean,
  // since each host can type a line break as the Enter key, which can send
  // the text. Only while it waits: an answered card, like the turn's steps,
  // leaves the text out.
  const prompt = q.prompt || '';
  const stepPills = useMemo(() => (isBrowserStepCard(q) ? parseBrowserStepPrompt(prompt) : null), [q, prompt]);
  const promptBody = useMemo(
    () => (stepPills ? (
      <div className="flex flex-col gap-2">
        <span className="font-medium [overflow-wrap:anywhere]">{stepPills.action}</span>
        {stepPills.typed && !settled ? (
          <figure className="m-0 flex flex-col gap-1">
            <figcaption className="text-xs text-ink-3">
              {t(typedTextHasMarks(stepPills.typed) ? 'askUser.browserStep.typedTextKeys' : 'askUser.browserStep.typedText')}
            </figcaption>
            <blockquote
              data-testid="browser-step-typed"
              className="m-0 whitespace-pre-wrap rounded-md border-l-2 border-line bg-surface-2 px-3 py-2 font-body text-sm text-ink [overflow-wrap:anywhere]"
            >
              {typedTextShown(stepPills.typed)}
            </blockquote>
          </figure>
        ) : null}
      </div>
    ) : prompt.trim().includes('\n') ? (
      <MarkdownContent
        text={prompt}
        softBreaks
        codeOverflowCue
        neutralizeLoopback
        enableForms={false}
        enableCharts={false}
      />
    ) : (
      <div className="whitespace-pre-wrap font-medium [overflow-wrap:anywhere]">{prompt.trim()}</div>
    )),
    [prompt, stepPills, settled, t],
  );

  // This is the only interactive control in an otherwise static stream, it
  // appears unprompted mid-turn, and it blocks the agent — so a screen-reader
  // user needs to be told it is their turn. The region has to mount EMPTY and
  // be filled on a later commit: aria-live announces content CHANGES, so a
  // card that arrives with its text already in place is silent. The line is
  // fixed: the prompt can be a long markdown brief, and it is read through
  // the options group's aria-labelledby instead.
  const announcement = useLiveAnnouncement(settled ? '' : t('askUser.announcement'));

  const send = async (payload) => {
    if (settled || busy) return;
    setBusy(true);
    if (reopened) {
      // Stays busy: the sent message starts a new turn, which closes this card.
      onAnswerAsMessage?.(payload.values.map(labelOf).join(', '));
      return;
    }
    /* The commit hold on the web: on Approve the browser records the approval
       first, and the card is answered only once it has. Any other answer
       declines the held step first, which also drops an approval recorded
       before, and the card is answered whatever the decline answers. */
    if (host.isWeb && isBrowserApprovalCard(q.question_id)) {
      const held = browserApprovalIds(q.question_id);
      const approving = payload.values?.length === 1 && payload.values[0] === BROWSER_APPROVE_VALUE;
      if (approving && !held) {
        setRefusal(unreadableApproval());
        setBusy(false);
        return;
      }
      if (approving && recordedApproval.current !== held.pendingId) {
        const recorded = await recordBrowserApproval(held);
        if (!recorded.ok) {
          setRefusal(recorded.message);
          setBusy(false);
          return;
        }
        recordedApproval.current = held.pendingId;
      }
      if (!approving && held) {
        recordedApproval.current = null;
        await declineBrowserApproval(held);
      }
    }
    setRefusal('');
    const result = await submitAnswer(conversationId, q.question_id, payload);
    // `busy` is cleared ONLY for a failure the user can retry. On success the
    // card stays disabled until `settled` flips, which needs the
    // ask_user_answered event — clearing here would fully re-enable every
    // control in the window between the 200 and that event, and a second click
    // in that window submits again and 409s.
    const retryable = result?.status === 'error' || result?.status === 'rejected';
    if (retryable) setBusy(false);
    if (result?.status === 'not_found') setGone(true);
    // The conversation id AND the question id travel with the result: the
    // listener must not have to assume this card belongs to whatever
    // conversation is currently open, nor that this is the only question that
    // conversation has ever asked.
    onAnswered?.(result, conversationId, q.question_id);
  };

  const onOption = (value) => {
    if (!isMany) {
      void send({ values: [value] });
      return;
    }
    setPicked((prev) =>
      prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value],
    );
  };

  const options = q.options || [];
  const labelOf = (value) => options.find((o) => o.value === value)?.label || value;
  // The typed text, or what the user picked in the answer's own order. It is
  // echoed nowhere else, so a card reloaded once answered must say it.
  const answerText = answer?.text || (answer?.values || []).map(labelOf).join(', ');
  // A held browser step is a yes or no, asked as every approval is.
  const approve = !reopened && isBrowserStepCard(q) && options.length === 2
    ? options.find((o) => o.value === BROWSER_APPROVE_VALUE) : null;
  const refuse = approve && options.find((o) => o !== approve);
  const skip = { label: t('askUser.skip'), onClick: () => send({ skipped: true }), disabled: busy };

  if (positionCard && (answer || !positionLate)) return null;

  const receipt = {
    denied: t('askUser.skipped'),
    expired: answer?.status === 'timeout' ? t('askUser.timedOut') : t('askUser.noLongerActive'),
    answered: approve
      ? t(answer?.values?.[0] === approve.value ? 'askUser.browserStep.approved' : 'askUser.browserStep.cancelled')
      : answerText,
  }[state];
  const live = <div className="sr-only" role="status" aria-live="polite">{announcement}</div>;

  if (approve && !settled) {
    return (
      <>
        {live}
        <ApprovalFrame
          id={q.question_id}
          icon={Globe}
          request={promptBody}
          question={t('askUser.browserStep.title')}
          where={stepPills?.site && <span title={stepPills.url}>{stepPills.site}</span>}
          note={stepPills && t('askUser.browserStep.intro')}
          busy={busy}
          error={refusal}
          onAllow={() => onOption(approve.value)}
          onDeny={() => onOption(refuse.value)}
          overflow={[skip]}
        />
      </>
    );
  }

  return (
    <>
      {live}
      <DecisionCard
        // The hint says what the composer enforces: a select-only question
        // refuses typed text, so the user learns it before hitting it.
        question={(
          <span className="text-xs text-ink-3">
            {q.allow_custom || reopened ? t('askUser.hintCustom') : t('askUser.hintSelectOnly')}
          </span>
        )}
        error={refusal}
        // Single-select sends on the option click, so it has no primary.
        actions={{
          secondary: reopened ? null : skip,
          primary: isMany
            ? { label: t('askUser.send'), onClick: () => send({ values: picked }), disabled: picked.length === 0 || busy }
            : null,
        }}
        state={state}
        summary={stepPills?.action || firstLine(prompt)}
        receipt={receipt}
      >
        {/* Only paragraphs reset their outer margins in the markdown sizes;
            drop them for a leading heading or trailing list in the card. */}
        <div
          id={promptId}
          className="text-ink [&>.markdown-content>:first-child]:mt-0 [&>.markdown-content>:last-child]:mb-0"
        >
          {promptBody}
        </div>
        {approve ? null : (
          <OptionList
            options={options}
            many={isMany}
            disabled={settled || busy}
            labelledBy={promptId}
            // Single-select sends on click, so "selected" there only ever means
            // the server's answer. Picks are staged locally until Send.
            selected={isMany && !settled ? picked : answer?.values || []}
            onPick={onOption}
          />
        )}
        {/* A typed answer, whole: the settled line cuts a long one. */}
        {answer?.text && <div className="whitespace-pre-wrap font-medium [overflow-wrap:anywhere]">{answer.text}</div>}
      </DecisionCard>
    </>
  );
}
