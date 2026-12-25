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
import { saveApproveSteps, useBrowserPrefs } from '../lib/browserPrefs';
import { parseBrowserStepPrompt, typedTextHasMarks, typedTextShown } from '../lib/browserStepPrompt';
import { Switch } from './ui/Switch';
import { MarkdownContent, MarkdownPlainText } from './markdown/MarkdownContent';
import DecisionCard from './DecisionCard';
import { cn } from '../lib/cn';
import Ico from './Icons';
import { useTranslation } from '../../lib/i18n';

// An option button. Hover is `enabled:` only and the cursor resets when
// disabled: `hover:` also matches a disabled button, and globals.css gives
// every button a pointer, so a settled card still looked live. Explicit bg-*
// on both branches: preflight is off, so a button with no background falls
// through to native chrome. Only unselected options dim: the chosen one is
// the answer.
const OPTION = 'flex w-full items-start gap-3 rounded-lg border-0 px-2 py-1.5 text-left font-body text-sm transition-colors disabled:cursor-default';
const OPTION_IDLE = 'bg-transparent text-ink enabled:hover:bg-surface-2 disabled:opacity-60';
const OPTION_SELECTED = 'bg-accent-bg text-ink font-medium';

/**
 * Where a question is in its life, in ChatCardShell's state vocabulary. The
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

  /* A held browser step's card offers Skip approvals: it turns Approve
     browser steps off (the person's setting, as in Settings) for steps held
     later. This card, and every other that was waiting then, still needs its
     own answer (lib/browserPrefs.js). */
  const offersSkip = !reopened && !settled && isBrowserStepCard(q) && !isPositionClickCard(q);
  const [skipSaving, setSkipSaving] = useState(false);
  const setSkipApprovals = async (skip) => {
    setSkipSaving(true);
    await saveApproveSteps(!skip);
    setSkipSaving(false);
  };

  // Only a multi-line prompt is markdown: the ask_user tool asks for one
  // plain-text line, and markdown would lose text in it ("<div>" vanishes,
  // "__init__" turns bold). The multi-line PRD brief needs softBreaks for its
  // single-newline lines; forms and charts stay off so a fence is plain code,
  // and a code line too wide for the card is marked as scrolling, since the
  // person approves what the brief shows.
  // Memoised: ChatView re-renders on every streamed delta, and each card
  // would otherwise re-parse its brief every time.
  // A held browser step's card says its action and site on one line, in place
  // of anton's fenced address and step (lib/browserStepPrompt.js); any other
  // prompt shows as written. The line wraps rather than cuts, so a long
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
        <div className="flex flex-wrap items-baseline gap-x-3 [overflow-wrap:anywhere]">
          <span className="min-w-0 flex-1 basis-40 font-medium">{stepPills.action}</span>
          {stepPills.site ? <span title={stepPills.url} className="min-w-0 text-ink-2">{stepPills.site}</span> : null}
        </div>
        {settled ? null : <span className="text-xs text-ink-3">{t('askUser.browserStep.intro')}</span>}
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
      const labelOf = (v) => (q.options || []).find((o) => o.value === v)?.label || v;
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

  const chosen = new Set(answer?.values || []);
  const chosenLabels = (answer?.values || []).map((v) => {
    const opt = (q.options || []).find((o) => o.value === v);
    return opt?.label || v;
  });
  // The typed text, or what the user picked in the answer's own order, mapped
  // back to the labels they clicked. Rendered because a card reloaded in the
  // answered state otherwise showed the prompt, greyed buttons, and nothing at
  // all about the choice — the state the props-derived `settled` design exists
  // to serve.
  const answerText = answer?.text || chosenLabels.join(', ');

  // Single-select submits on the option click, so it has no primary; a
  // multi-select stages picks until Send. The hint says what the composer
  // enforces: a select-only question refuses typed text (it would be rejected
  // as an answer, and it cannot be sent as a message without deadlocking the
  // blocked turn), so the user learns it before hitting it.
  // A held browser step is a yes or no, so its answers are buttons rather than
  // a list where Approve reads like any other choice.
  const options = q.options || [];
  const approve = !reopened && isBrowserStepCard(q) && options.length === 2
    ? options.find((o) => o.value === BROWSER_APPROVE_VALUE) : null;
  const refuse = approve && options.find((o) => o !== approve);
  const actions = settled ? null : approve ? {
    primary: { label: approve.label || approve.value, onClick: () => onOption(approve.value), disabled: busy },
    secondary: { label: refuse.label || refuse.value, onClick: () => onOption(refuse.value), disabled: busy },
    overflow: [{ label: t('askUser.skip'), onClick: () => send({ skipped: true }), disabled: busy }],
  } : {
    secondary: reopened ? null : { label: t('askUser.skip'), onClick: () => send({ skipped: true }), disabled: busy },
    primary: isMany
      ? { label: t('askUser.send'), onClick: () => send({ values: picked }), disabled: picked.length === 0 || busy }
      : null,
  };

  if (positionCard && (answer || !positionLate)) return null;

  // The receipt a settled card ends with. The answer is body text, not a
  // status caption: a composer-typed answer is not echoed as a user message
  // anywhere else. The bold prefix (styled like markdown bold) sets it apart
  // from the prompt, which uses the same prose style.
  const receipt = {
    denied: t('askUser.skipped'),
    expired: answer?.status === 'timeout' ? t('askUser.timedOut') : t('askUser.noLongerActive'),
    answered: answerText ? (
      <MarkdownPlainText>
        <strong className="font-semibold text-ink">{t('askUser.answered')}</strong> {answerText}
      </MarkdownPlainText>
    ) : undefined,
  }[state];

  return (
    <DecisionCard
      question={approve ? (stepPills ? t('askUser.browserStep.title') : null) : (
        <span className="text-xs text-ink-3">
          {q.allow_custom || reopened ? t('askUser.hintCustom') : t('askUser.hintSelectOnly')}
        </span>
      )}
      error={!settled && refusal}
      actions={actions}
      state={state}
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

      <div className="sr-only" role="status" aria-live="polite">{announcement}</div>

      {/* role="group" + aria-labelledby ties the options to the prompt, so the
          prompt is announced when focus enters the group rather than being a
          loose line of text above unrelated buttons.

          Deliberately NOT role="radiogroup" for single-select: that contract
          promises arrow-key navigation with a roving tabindex, which these
          plain tab-stop buttons do not implement, and a half-kept promise reads
          worse to a screen reader than an honest toggle group. `aria-pressed`
          is therefore set in BOTH modes — for single-select it reflects the
          server's recorded answer. */}
      {approve ? null : <div
        className="-mx-2 flex flex-col"
        role="group"
        aria-labelledby={promptId}
        // 1–9 pick an option while focus is in the options (never from the
        // composer, so typing a reply can't answer by accident).
        onKeyDown={(e) => {
          if (settled || busy || e.metaKey || e.ctrlKey || e.altKey) return;
          const n = Number(e.key);
          const option = Number.isInteger(n) && n >= 1 && n <= 9 ? (q.options || [])[n - 1] : null;
          if (!option) return;
          e.preventDefault();
          onOption(option.value);
        }}
      >
        {options.map((option, index) => {
          // Single-select submits on click, so "selected" only ever means
          // the server-confirmed answer. Multi-select stages picks locally
          // until Send, so before settling it must reflect that local
          // toggle — otherwise a click has no visible effect at all. Once
          // settled, the confirmed `chosen` set is the source of truth for
          // both.
          const isSelected = isMany
            ? (settled ? chosen.has(option.value) : picked.includes(option.value))
            : chosen.has(option.value);
          return (
            <button
              key={option.value}
              type="button"
              disabled={settled || busy}
              data-chosen={isSelected ? 'true' : 'false'}
              aria-pressed={isSelected}
              onClick={() => onOption(option.value)}
              className={cn(OPTION, isSelected ? OPTION_SELECTED : OPTION_IDLE)}
            >
              {/* The number is the key that picks it; a pick-several option is a checkbox. */}
              <span
                aria-hidden
                className={cn(
                  'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-xs',
                  isMany && 'box-border rounded border border-solid',
                  isSelected ? 'border-accent text-accent' : 'border-line-2 text-ink-4',
                )}
              >
                {isSelected ? Ico.check(isMany ? 12 : 14) : !settled && !isMany && index < 9 ? index + 1 : null}
              </span>
              <span className="flex min-w-0 flex-col">
                <span>{option.label || option.value}</span>
                {option.detail ? (
                  <span className="text-xs font-normal text-ink-4">{option.detail}</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>}

      {offersSkip ? (
        <div className="flex items-center gap-2">
          <span aria-hidden className="text-xs text-ink-4">{t('askUser.skipApprovals')}</span>
          <Switch
            size="sm"
            checked={browserPrefs.askToApprove === false}
            disabled={skipSaving}
            onCheckedChange={(skip) => void setSkipApprovals(skip)}
            aria-label={t('askUser.skipApprovals')}
          />
        </div>
      ) : null}
    </DecisionCard>
  );
}
