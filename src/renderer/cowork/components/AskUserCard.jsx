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
import BrowserStepPills from './BrowserStepPills';
import { Switch } from './ui/Switch';
import { MarkdownContent, MarkdownPlainText } from './markdown/MarkdownContent';
import ChatCardShell from './ChatCardShell';
import { cn } from '../lib/cn';
import Ico from './Icons';
import Kbd from './ui/Kbd';
import { ToggleGroup } from './ui/ToggleGroup';
import { VoiceChoices, VoiceLibraryDialog } from './VoicePicker';
import { initialRowPicks, KNOWN_ROWS, orderedPicks, pickInRow, rowForm, voiceCard } from '../lib/askUserRows';
import { fetchVoices, saveDefaultVoice } from '../lib/voiceLibrary';
import { useTranslation } from '../../lib/i18n';

// An option button. Hover is `enabled:` only and the cursor resets when
// disabled: `hover:` also matches a disabled button, and globals.css gives
// every button a pointer, so a settled card still looked live. Explicit bg-*
// on both branches: preflight is off, so a button with no background falls
// through to native chrome. Only unselected options dim: the chosen one is
// the answer.
const OPTION = 'flex w-full items-center gap-3 rounded-lg border-0 px-3 py-2 text-left text-sm transition-colors disabled:cursor-default';
const OPTION_IDLE = 'bg-transparent text-ink enabled:hover:bg-surface-3 disabled:opacity-60';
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
  /* Two layouts drawn from the option values alone (lib/askUserRows,
     ENG-6108): the row form, one line of one-tap choices per row, each row
     starting on its first option; and the voice card, voices with a ▶ each.
     Any other card is the list below. */
  const rows = useMemo(() => rowForm(q), [q]);
  const voices = useMemo(() => (rows ? null : voiceCard(q)), [q, rows]);
  const [rowPicks, setRowPicks] = useState(() => initialRowPicks(rows));
  const [moreRows, setMoreRows] = useState(false);
  const [voicePick, setVoicePick] = useState(() => voices?.[0]?.value || '');
  // Each card voice's ▶ plays the server's copy of its free sample, when the voice list has one.
  const [samples, setSamples] = useState({});
  const voiceIds = voices ? voices.map((v) => v.id).join('\n') : '';
  useEffect(() => {
    if (!voiceIds) return undefined;
    const controller = new AbortController();
    const ids = new Set(voiceIds.split('\n'));
    fetchVoices({ signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted) return;
        setSamples(Object.fromEntries(list.filter((v) => ids.has(v.id) && v.previewUrl).map((v) => [v.id, v.previewUrl])));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [voiceIds]);
  const [library, setLibrary] = useState(false);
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
  // A held browser step's card says its site and action as pills, under one
  // short line, in place of anton's fenced address and step
  // (lib/browserStepPrompt.js); any other prompt shows as written. The pills
  // wrap rather than cut, so a long address keeps its owning domain on a
  // phone. A typing step's text shows whole under them, line breaks kept,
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
      <div className="flex flex-col gap-1.5">
        <MarkdownPlainText>
          <strong className="font-semibold text-ink">{t('askUser.browserStep.title')}</strong>
          {' '}<span className="text-ink-3">{t('askUser.browserStep.intro')}</span>
        </MarkdownPlainText>
        <BrowserStepPills pills={stepPills} wrap />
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
      <MarkdownPlainText>{prompt.trim()}</MarkdownPlainText>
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
      onAnswerAsMessage?.(payload.text || (payload.values || []).map(labelOf).join(', '));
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

  const pickedVoice = voices?.find((v) => v.value === voicePick) || null;
  // A voice picked is also the person's default from now on.
  const sendVoice = (voice, payload) => {
    void saveDefaultVoice({ id: voice.id, name: voice.name ?? voice.label });
    void send(payload);
  };
  const primaryAction = rows
    ? { label: t('askUser.send'), onClick: () => send({ values: orderedPicks(q, rowPicks) }), disabled: rowPicks.length === 0 || busy }
    : voices
      ? {
        label: pickedVoice ? t('voices.use', { name: pickedVoice.label }) : t('voices.choose'),
        onClick: () => { if (pickedVoice) sendVoice(pickedVoice, { values: [pickedVoice.value] }); },
        disabled: !pickedVoice || busy,
      }
      : isMany
        ? { label: t('askUser.send'), onClick: () => send({ values: picked }), disabled: picked.length === 0 || busy }
        : null;

  // Single-select submits on the option click, so it has no primary; a
  // multi-select stages picks until Send. The row form and the voice card
  // stage picks too. The hint says what the composer
  // enforces: a select-only question refuses typed text (it would be rejected
  // as an answer, and it cannot be sent as a message without deadlocking the
  // blocked turn), so the user learns it before hitting it.
  const actions = settled ? null : {
    leading: (
      <span className="font-body text-xs leading-snug text-ink-4">
        {q.allow_custom || reopened
          ? t('askUser.hintCustom')
          : t('askUser.hintSelectOnly')}
      </span>
    ),
    secondary: reopened ? null : { label: t('askUser.skip'), onClick: () => send({ skipped: true }), disabled: busy },
    primary: primaryAction,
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
    <ChatCardShell
      tone="question"
      kind={!settled && t('askUser.needsAnswer')}
      actions={actions}
      state={state}
      receipt={receipt}
    >
      {/* Only paragraphs reset their outer margins in the markdown sizes;
          drop them for a leading heading or trailing list in the card. */}
      <div
        id={promptId}
        className="mb-2 text-ink [&>.markdown-content>:first-child]:mt-0 [&>.markdown-content>:last-child]:mb-0"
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
      {rows ? (
        <RowForm
          rows={rows}
          picks={settled ? (answer?.values || []) : rowPicks}
          onPick={(row, value) => setRowPicks((prev) => pickInRow(prev, row, value))}
          disabled={settled || busy}
          moreOpen={moreRows || settled}
          onMore={() => setMoreRows(true)}
          promptId={promptId}
        />
      ) : voices ? (
        <>
          <VoiceChoices
            voices={voices.map((v) => ({
              id: v.value,
              name: v.label,
              traits: v.detail,
              previewUrl: samples[v.id] || '',
            }))}
            value={settled ? (answer?.values?.[0] || '') : voicePick}
            onValueChange={setVoicePick}
            label={prompt.trim() || t('voices.libraryTitle')}
            disabled={settled || busy}
            keyPrefix={`card:${q.question_id || ''}`}
          />
          {/* The whole catalog, when a voice off the card can still answer it (as typed text). */}
          {!settled && (q.allow_custom || reopened) ? (
            <div className="mt-1 flex justify-end">
              <button type="button" className="ask-user-more" onClick={() => setLibrary(true)} disabled={busy}>
                {t('voices.more')} <span aria-hidden="true">›</span>
              </button>
            </div>
          ) : null}
          <VoiceLibraryDialog
            open={library}
            onClose={() => setLibrary(false)}
            busy={busy}
            selectedId={pickedVoice?.id || ''}
            onPick={(voice) => {
              setLibrary(false);
              const offered = voices.find((v) => v.id === voice.id);
              sendVoice(voice, offered ? { values: [offered.value] } : { text: t('voices.answer', { name: voice.name, id: voice.id }) });
            }}
          />
        </>
      ) : (
      <div
        className="group/opts flex flex-col gap-0.5"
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
        {(q.options || []).map((option, index) => {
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
              <span className="flex min-w-0 flex-col gap-0.5">
                <span>{option.label || option.value}</span>
                {option.detail ? (
                  <span className="text-xs font-normal text-ink-4">{option.detail}</span>
                ) : null}
              </span>
              {isSelected ? (
                <span aria-hidden className="ml-auto inline-flex shrink-0 text-accent">{Ico.check(14)}</span>
              ) : !settled && index < 9 ? (
                // Shown only while the options have keyboard focus, when 1–9 work.
                <span aria-hidden className="ml-auto hidden shrink-0 opacity-60 group-focus-within/opts:inline-flex"><Kbd>{index + 1}</Kbd></span>
              ) : null}
            </button>
          );
        })}
      </div>
      )}

      {refusal && !settled ? <div role="alert" className="mt-2 text-xs text-danger">{refusal}</div> : null}

      {offersSkip ? (
        <div className="mt-2 flex items-center justify-end gap-2 px-3">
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
    </ChatCardShell>
  );
}

/**
 * The row form (ENG-6108): each row of a card named by row as one line of
 * one-tap choices, its name beside it (above it on a phone). Secondary rows
 * wait behind "More options".
 */
function RowForm({ rows, picks, onPick, disabled, moreOpen, onMore, promptId }) {
  const { t } = useTranslation('chat');
  const shown = rows.filter((row) => moreOpen || !row.secondary);
  const hidden = rows.length - shown.length;
  return (
    // The pane's own width decides the layout (a narrow side pane as a phone), not the window's.
    <div className="ask-user-rows-pane" role="group" aria-labelledby={promptId}>
    <div className="ask-user-rows">
      {shown.map((row) => {
        const label = KNOWN_ROWS.has(row.name)
          ? t(`askUser.rows.${row.name}`)
          : row.name.charAt(0).toUpperCase() + row.name.slice(1).replace(/[-_]/g, ' ');
        const inRow = row.options.map((o) => o.value);
        const rowPicks = picks.filter((v) => inRow.includes(v));
        const options = row.options.map((option) => ({
          value: option.value,
          label: option.label || option.value,
          ...(option.detail ? { tooltip: option.detail } : {}),
        }));
        const pick = (value) => onPick(row, value);
        return (
          <div key={row.name} className="ask-user-row">
            <span className="ask-user-row-name" aria-hidden="true">{label}</span>
            {row.multi ? (
              <ToggleGroup
                size="sm"
                wrap
                aria-label={t('askUser.rows.several', { row: label })}
                values={rowPicks}
                onValuesChange={(next) => {
                  // The one value that changed.
                  const changed = next.find((v) => !rowPicks.includes(v)) || rowPicks.find((v) => !next.includes(v));
                  if (changed) pick(changed);
                }}
                options={options}
                disabled={disabled}
              />
            ) : (
              <ToggleGroup
                size="sm"
                wrap
                aria-label={label}
                value={rowPicks[0] || ''}
                onValueChange={pick}
                options={options}
                disabled={disabled}
              />
            )}
          </div>
        );
      })}
      {hidden > 0 ? (
        <div className="flex justify-end">
          <button type="button" className="ask-user-more" onClick={onMore} disabled={disabled}>
            {t('askUser.rows.more')} <span aria-hidden="true">›</span>
          </button>
        </div>
      ) : null}
    </div>
    </div>
  );
}
