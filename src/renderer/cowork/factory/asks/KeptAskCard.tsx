/*
 * A kept card (`kept_ask`): the copy of a plan, a question, or a draft PR or
 * Linear request that a restart, a quit or the time limit cut off, so
 * its agent no longer waits on it. The card shows what was cut off and what
 * cut it, and offers the buttons its `kept.actions` name. Ask again, and
 * Answer on a question, have desktop main write a `kept_ask` send record,
 * whose create claims the card, and type the line the sidecar builds into
 * the agent (answerFactoryKeptAsk). The card then reads Sent until the line
 * reaches the agent, which answers it, or comes back unsent, which makes it
 * clickable again. A Codex engine agent has no tab to type into, so its Ask
 * again and Answer go through the answer route, and the sidecar gives the
 * agent the line. Dismiss closes the card through the answer route, Sent
 * or not. A kept card's stream preview carries no `kept`, so it reads as its
 * summary, with no buttons, until the snapshot brings the rest.
 *
 * It draws with the live card's parts and classes (FactoryAskCard): the
 * DecisionTray card with its line and heading, and on the agent and work
 * item pages one AskRow whose Details holds the card's body. The card's line
 * starts with a clock and "Cut-off request · plan", and the cut's reason
 * reads in the warning's color, in the card and in Details.
 */
import { Clock } from 'lucide-react';
import { useContext, useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { DecisionTray } from '../../code/DecisionTray';
import type { ActionBarProps } from '../../components/ui/ActionBar';
import Button from '../../components/ui/Button';
import { Textarea } from '../../components/ui/Input';
import { isOneOf, KEPT_LINE_REFUSALS, TRAY_HOLD_REASONS, type KeptDismiss, type KeptLine, type KeptLineRefusal } from '../../../../shared/factory-contract';
import type { SendRefusal, SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { answerFactoryKeptAsk } from '../../../platform/host';
import { FAILURE_LINES, REASON_LINES, REFUSAL_LINES, type SendFailure } from '../queue/queueModel';
import type { Translate } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { NoteResumeButton, offersNoteResume } from '../resume/NoteResumeButton';
import { LegendText, OptionText, optionNaming } from './AskText';
import { AskDetails, AskRow, AskRowActions, AskRowIcon, DetailsActions, useKeptContent } from './AskRow';
import type { AskCardProps } from './FactoryAskCard';
import { keptAnswerItems, keptAnswersValid, keptTypedChars } from './keptAnswers';
import { PlanBox } from './PlanAsk';
import { AskCardsInFull } from './askCardsInFull';
import { useKeptReplyDraft } from './askDrafts';
import { keptHeading, shortLine, slot, withSlots } from './askHeading';
import { askProjectionKey, shownKind, takesTypedAnswer, type KeptAsk, type QuestionReply } from './types';
import { AskAnswerRefused } from './useFactoryAsks';

export interface KeptAskCardProps extends Pick<AskCardProps, 'ask' | 'agent' | 'workItem' | 'onAnswer' | 'onErrorChange'> {
  layout: 'card' | 'row';
  /* How the card closed, in History's words, or null while it is open. */
  closedLine: string | null;
}

/* Why a click on the card didn't go through: desktop main's refusal or
   failure of the send record's write, the sidecar's refusal of a Codex
   engine agent's line, or any other click the answer route refused
   (`answerRefused`) or never answered (`answerFailed`). */
type KeptFailure = SendRefusal | SendFailure | KeptLineRefusal | 'answerRefused' | 'answerFailed';

/* The failures the same click can get past when sent again: the queue or
   the answer route was out of reach, or the user can clear what the sidecar
   named, as by resuming the agent. Every other one stands. `not_due`
   says the card closed or already sent its line, `no_agent` that no agent
   runs to type into, and the rest are refusals a second try meets again. */
const RETRYABLE_KEPT_FAILURES: ReadonlySet<KeptFailure> = new Set(['unavailable', 'answerFailed', ...KEPT_LINE_REFUSALS]);

/* Whether `failure` is the send's own failure, which FAILURE_LINES words. */
function sendFailure(failure: KeptFailure): failure is SendFailure {
  return Object.hasOwn(FAILURE_LINES, failure);
}

/* A failure's line, with the agent's name where it has one. */
function failureLine(failure: KeptFailure, t: Translate, agent: string): string {
  if (failure === 'answerRefused' || failure === 'answerFailed' || failure === 'line_not_sent') return t('asks.answerFailed');
  if (isOneOf(KEPT_LINE_REFUSALS, failure)) return t('asks.kept.refusals.' + failure);
  return t(sendFailure(failure) ? FAILURE_LINES[failure] : REFUSAL_LINES[failure], { agent });
}

/* Whether the card offers Answer: a question the agent can still take an
   answer for, with the bound of the answer's typed text. */
function answerOffer(kept: KeptAsk): { questions: KeptAsk['shown'] & { shows: 'questions' }; maxChars: number } | null {
  const { shown, answer_max_chars: maxChars } = kept;
  if (!kept.actions.includes('answer') || shown.shows !== 'questions' || maxChars === null) return null;
  return { questions: shown, maxChars };
}

export function KeptAskCard({ ask, agent, workItem, onAnswer, onErrorChange, layout, closedLine }: KeptAskCardProps) {
  const { t } = useTranslation('factory');
  const { kept } = ask;
  const open = ask.state === 'open';
  const sent = open && Boolean(ask.sent_at);
  const kind = t('asks.kinds.kept_ask');
  const label = agent ? t('asks.agentKind', { agent, kind }) : kind;
  const status = !open ? closedLine : sent ? t('asks.states.sent') : null;
  const names = [agent, workItem].filter((name): name is string => Boolean(name));
  const line = [...(names.length ? names : [kind]), status].filter(Boolean).join(' · ');
  const cardIdentity = {
    'data-factory-ask': ask.ask_id, 'data-factory-opening': askProjectionKey(ask), 'data-factory-epoch': ask.storeEpoch,
    'data-factory-project': ask.project_id, 'data-factory-ask-state': ask.state,
  };
  /* A preview names the card by its summary, and the snapshot brings the rest. */
  if (!kept) {
    if (layout === 'row') {
      return <AskRow tone="ask" icon={<AskRowIcon kind={ask.kind} tone="ask" />} kind={kind} text={shortLine(ask.summary)} title={ask.summary}
        data={{ ...cardIdentity, 'data-factory-ask-kind': ask.kind }} />;
    }
    return <article {...cardIdentity} className="factory-ask" tabIndex={-1}>
      <DecisionTray focusOnMount={false} label={label}>
        <div className="factory-ask__body">
          <p className="factory-ask__line">{line}</p>
          <h3 className="code-decision-tray__question">{shortLine(ask.summary)}</h3>
        </div>
      </DecisionTray>
    </article>;
  }
  return <KeptBody ask={ask} kept={kept} agent={agent} onAnswer={onAnswer} onErrorChange={onErrorChange} layout={layout}
    label={label} line={line} names={names} status={status} cardIdentity={cardIdentity} />;
}

/* An open or closed kept card with its `kept`. `status` is the line's last
   part, Sent or how the card closed, or null while it is open and unsent.
   `names` are the card's agent and work item, where the host names them. */
function KeptBody({ ask, kept, agent, onAnswer, onErrorChange, layout, label, line, names, status, cardIdentity }: Omit<KeptAskCardProps, 'closedLine' | 'workItem'> & {
  kept: KeptAsk; label: string; line: string; names: string[]; status: string | null; cardIdentity: Record<string, string | number | undefined>;
}) {
  const { t } = useTranslation('factory');
  /* The stage row's Answer popover already names the agent and the work item. */
  const inPopover = useContext(AskCardsInFull) !== null;
  const row = layout === 'row';
  const [folded, setFolded] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsContent = useKeptContent();
  const [edits, setEdits] = useState<QuestionReply[]>([]);
  const [heldReplies, holdReplies] = useKeptReplyDraft(ask);
  const replies = heldReplies ?? edits;
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  /* A failure holds for the card as it was when the click failed: once the
     card reads Sent, comes back from Sent or closes, the failure is gone. */
  const settled = `${ask.state}|${ask.sent_at ?? ''}`;
  const [failed, setFailed] = useState<{ at: string; failure: KeptFailure } | null>(null);
  /* The click Retry sends again after it failed. */
  const lastClick = useRef<(() => Promise<void>) | null>(null);
  const groupId = useId();
  const open = ask.state === 'open';
  const sent = open && Boolean(ask.sent_at);
  const agentName = agent ?? ask.agent_name ?? '';
  const sessionId = ask.session_id;
  /* Ask again and Answer type into the card's agent, so they need its session. */
  const clickable = open && !sent && sessionId !== null;
  const snapshot = useInboxSnapshot();
  const current = snapshot && (ask.storeEpoch === undefined || ask.storeEpoch === snapshot.epoch)
    ? snapshot.sessions.find(row => row.session_id === sessionId && row.project_id === ask.project_id) : null;
  /* A stopped tab can still take queued lines. Only main knows that a
     failed restore left no local tab at all. After that refusal offer
     the note, then leave delivery to a new click on the resumed agent. */
  const stoppedTab = current?.harness === 'codex_tab' && current.state === 'stopped' && current.line_code === 'not_back';
  const needsTab = clickable && heldReplies !== undefined && stoppedTab;
  const failure = failed?.at === settled ? failed.failure : needsTab ? 'no_agent' : null;
  const resume = needsTab && offersNoteResume(current)
    ? <NoteResumeButton agent={current} name={agentName} variant="primary" className="self-start justify-self-start" /> : null;
  useEffect(() => {
    if ((!open || sent) && heldReplies !== undefined) holdReplies(undefined);
  }, [open, sent, heldReplies, holdReplies]);
  const canClick = clickable && !busy;
  const offer = answerOffer(kept);
  const answering = offer !== null && clickable;
  const answers = offer ? keptAnswerItems(replies, offer.questions.questions) : [];
  const typed = keptTypedChars(answers);
  const answerReady = offer !== null && keptAnswersValid(offer.questions.questions, answers, offer.maxChars);
  /* A row that shows an error tells the list, which puts it first, and
     takes it off the list's errors when it leaves, as a live row does. */
  const reportError = useEffectEvent((error: boolean) => onErrorChange?.(error));
  const hasError = row && failure !== null;
  useEffect(() => {
    reportError(hasError);
    return () => { if (hasError) reportError(false); };
  }, [hasError]);

  async function click(run: () => Promise<KeptFailure | null>) {
    if (sending.current) return;
    sending.current = true;
    lastClick.current = () => click(run);
    setBusy(true);
    try {
      const outcome = await run();
      if (outcome === 'no_agent' && stoppedTab) {
        holdReplies(replies);
        setFailed(null);
        return;
      }
      if (outcome === null && heldReplies !== undefined) holdReplies(undefined);
      setFailed(outcome === null ? null : { at: settled, failure: outcome });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  /* The answer route takes the click: a Dismiss, or a Codex engine agent's line. */
  function answerRoute(body: KeptDismiss | KeptLine) {
    void click(async () => {
      try {
        await onAnswer(ask.ask_id, body);
        return null;
      } catch (cause) {
        if (!(cause instanceof AskAnswerRefused)) return 'answerFailed';
        return KEPT_LINE_REFUSALS.find(reason => reason === cause.bodyReason) ?? 'answerRefused';
      }
    });
  }

  /* Desktop main writes the record and types the sidecar's line. A typed
     or queued line marks the card Sent at the next snapshot. */
  function sendLine(kept: KeptLine) {
    if (!sessionId) return;
    if (ask.harness === 'codex_engine') return answerRoute(kept);
    void click(async () => {
      let outcome: SendTypeOutcome;
      try {
        outcome = await answerFactoryKeptAsk(sessionId, ask.ask_id, kept);
      } catch {
        return 'unavailable';
      }
      if (outcome.kind === 'refused') return outcome.refusal;
      if (outcome.kind === 'failed') return outcome.failure;
      return null;
    });
  }

  const askAgain = kept.actions.includes('ask_again') ? { label: t('asks.kept.askAgain'), disabled: !canClick, onClick: () => sendLine({ decision: 'ask_again' }) } : null;
  const dismissAction = open && kept.actions.includes('dismiss') ? { label: t('asks.kept.dismiss'), disabled: busy, onClick: () => answerRoute({ decision: 'dismiss' }) } : null;
  const actions: ActionBarProps = {};
  if (needsTab) {
    actions.secondary = dismissAction && { ...dismissAction, outlined: true };
  } else if (answering) {
    actions.primary = { label: t('asks.sendAnswer'), disabled: !canClick || !answerReady, onClick: () => sendLine({ decision: 'answer', answers }) };
    actions.secondary = askAgain;
    actions.tertiary = dismissAction;
  } else if (clickable) {
    actions.primary = askAgain;
    actions.secondary = dismissAction && { ...dismissAction, outlined: true };
  } else {
    /* Sent: the line waits to type, and Dismiss still closes the card. */
    actions.secondary = dismissAction && { ...dismissAction, outlined: true };
  }

  const shown = kept.shown;
  const heading = keptHeading(shown, t);
  const headingId = groupId + '-summary';
  const roomLeft = answering && offer ? offer.maxChars - typed : null;
  const holdReason = sent && kept.send_hold && isOneOf(TRAY_HOLD_REASONS, kept.send_hold) ? kept.send_hold : null;
  const offerLine = clickable && !needsTab
    ? t('asks.kept.offer.' + (shown.shows === 'plan' ? 'plan' : shown.shows === 'questions' ? (answering ? 'answer' : 'askAgain') : shown.shows))
    : null;

  function setReply(reply: QuestionReply) {
    const next = [...replies.filter(item => item.index !== reply.index), reply];
    if (heldReplies !== undefined) holdReplies(next);
    else setEdits(next);
  }

  const questions = shown.shows === 'questions' && shown.questions.map((question, index) => {
    const reply = replies.find(item => item.index === index) ?? { index, values: [], text: null };
    /* The card's heading already shows a lone question's text. */
    const headed = shown.questions.length === 1;
    const answerField = answering && takesTypedAnswer(question) && <label className="factory-ask__answer-label">
      <span>{t('asks.yourAnswer')}</span>
      <Textarea className="factory-ask__answer-input text-sm" rows={2} value={reply.text ?? ''}
        aria-describedby={groupId + '-room'} onChange={text => setReply({ index, values: [], text })} />
    </label>;
    /* A single-choice question draws the live card's option buttons. A pick
       stays marked until Send answer, since a kept answer types a line. */
    if (!question.multi_select) {
      return <fieldset key={index} disabled={!answering || busy} className="factory-ask__question">
        <legend className={headed ? 'sr-only' : undefined}>{shortLine(question.text)}</legend>
        {!headed && <LegendText text={question.text} />}
        {question.options.length > 0 && <div className="factory-ask__choices">{question.options.map((option, optionIndex) => {
          const optionId = `${groupId}-${index}-${optionIndex}`;
          const picked = reply.values.includes(option.label);
          return <Button key={option.label} size="sm" variant={picked ? 'tinted' : 'default'} disabled={!answering || busy}
            {...optionNaming(optionId, option, question.suggested === option.label)} aria-pressed={picked}
            onClick={() => setReply({ index, values: [option.label], text: null })}>
            <OptionText id={optionId} option={option} suggested={question.suggested === option.label} />
          </Button>;
        })}</div>}
        {answerField}
      </fieldset>;
    }
    return <fieldset key={index} disabled={!answering || busy} className="code-question">
      <legend className={headed ? 'sr-only' : undefined}>{shortLine(question.text)}</legend>
      {!headed && <LegendText text={question.text} />}
      {question.options.map((option, optionIndex) => {
        const optionId = `${groupId}-${index}-${optionIndex}`;
        const suggested = question.suggested === option.label;
        return <label key={option.label} className="code-question__option flex items-start gap-2">
          <input type={question.multi_select ? 'checkbox' : 'radio'} name={question.multi_select ? undefined : groupId + '-' + index}
            className="mt-0.5 shrink-0 accent-accent" {...optionNaming(optionId, option, suggested)}
            checked={reply.values.includes(option.label)}
            onChange={event => {
              const values = question.multi_select
                ? [...reply.values.filter(picked => picked !== option.label), ...(event.target.checked ? [option.label] : [])]
                : [option.label];
              setReply({ index, values, text: null });
            }} />
          <OptionText id={optionId} option={option} suggested={suggested} />
        </label>;
      })}
      {answerField}
    </fieldset>;
  });

  const rest: ReactNode = <>
    {open && <p className="factory-ask__kept-cut">{t('asks.kept.cut.' + kept.cut)}</p>}
    {shown.shows === 'plan' && <>
      <PlanBox plan={shown.plan} label={t('asks.kinds.plan_review')} />
      {shown.plan_truncated && <p className="factory-ask__quiet factory-ask__kept-note">{t('asks.kept.planCut')}</p>}
    </>}
    {questions}
    {roomLeft !== null && (roomLeft >= 0
      ? <p id={groupId + '-room'} className="factory-ask__quiet factory-ask__kept-room">{t('asks.kept.roomLeft', { count: roomLeft })}</p>
      : <p id={groupId + '-room'} role="alert">{t('asks.kept.overLimit', { count: -roomLeft })}</p>)}
    {shown.shows === 'draft_pr' && <p className="factory-ask__kept-head">{withSlots(t('asks.kept.draftPrHead', { head: slot('head'), base: slot('base'), repo: slot('repo') }), {
      head: <code>{shown.draft_pr.head}</code>, base: <code>{shown.draft_pr.base}</code>, repo: <code>{shown.draft_pr.repo}</code>,
    })}</p>}
    {shown.shows === 'linear_write' && <p className="whitespace-pre-wrap break-words">{shown.summary}</p>}
    {open && kept.answer_may_have_reached && <p role="note" className="factory-ask__kept-note">{t('asks.kept.mayHaveReached')}</p>}
    {offerLine && <p className="factory-ask__quiet factory-ask__kept-offer">{offerLine}</p>}
    {holdReason && <p className="factory-ask__quiet">{t(REASON_LINES[holdReason], { agent: agentName })}</p>}
    {failure && <p role="alert">{failureLine(failure, t, agentName)}</p>}
    {resume}
  </>;

  if (row) {
    const errorText = failure ? failureLine(failure, t, agentName) : null;
    const retry = failure !== null && RETRYABLE_KEPT_FAILURES.has(failure);
    const rowKind = errorText !== null ? t('asks.rows.error') : t('asks.kinds.kept_ask');
    const rowText = errorText ?? heading;
    const rowTitle = errorText ?? (shown.shows === 'questions' && shown.questions.length === 1 ? shown.questions[0].text : undefined);
    /* A row takes the clicks that need nothing typed. Answer opens Details,
       where the question's fields and Send answer wait, as a live
       question's row does. */
    const buttons = errorText !== null
      ? resume ?? (retry && <Button size="sm" disabled={busy} onClick={() => void lastClick.current?.()}>{t('asks.rows.retry')}</Button>)
      : <>
        {answering
          ? <AskRowActions actions={{ secondary: askAgain }} primary={false} secondary />
          : <AskRowActions actions={actions} primary secondary />}
        {answering && <Button size="sm" variant="primary" onClick={() => setDetailsOpen(true)}>{t('asks.rows.answer')}</Button>}
      </>;
    const tone = errorText !== null ? 'error' : 'ask';
    return <>
      <AskRow tone={tone} icon={<AskRowIcon kind={shownKind(ask)} tone={tone} />} kind={rowKind} text={rowText} title={rowTitle}
        note={errorText === null && status !== null ? <span className="factory-ask-row__state">{status}</span> : undefined}
        onDetails={() => setDetailsOpen(true)} data={{ ...cardIdentity, 'data-factory-ask-kind': ask.kind }}>
        {buttons}
      </AskRow>
      <AskDetails open={detailsOpen} onClose={() => setDetailsOpen(false)} title={label} subtitle={line} content={detailsContent}>
        <article className="factory-ask factory-ask--details" tabIndex={-1}>
          <div className="factory-ask-details__panel">
            <h3 id={headingId} className="code-decision-tray__question">{heading}</h3>
            <div className="factory-ask__rest">{rest}</div>
          </div>
          <DetailsActions actions={actions} />
        </article>
      </AskDetails>
    </>;
  }

  /* A draft PR or Linear card neither folds nor draws its line as a button,
     as the live ones; a plan or a question folds at its line. The line names
     what was cut off, then the card's agent and work item outside the
     popover, then its state. */
  const request = shown.shows === 'draft_pr' || shown.shows === 'linear_write';
  const cardClass = (shown.shows === 'plan' ? 'factory-ask factory-ask--plan' : shown.shows === 'draft_pr' ? 'factory-ask factory-ask--draft-pr'
    : shown.shows === 'linear_write' ? 'factory-ask factory-ask--linear' : 'factory-ask') + ' factory-ask--kept';
  const what = shown.shows === 'questions' ? (shown.questions.length === 1 ? 'question' : 'questions') : shown.shows;
  const cardLine = <>
    <Clock aria-hidden size={14} className="factory-ask__kept-clock" />
    {[t('asks.kinds.kept_ask'), t('asks.kept.shows.' + what), ...(inPopover ? [] : names), status].filter(Boolean).join(' · ')}
  </>;
  return <article {...cardIdentity} className={cardClass} tabIndex={-1}>
    <DecisionTray focusOnMount={false} label={label} actions={folded ? undefined : actions}>
      <div className="factory-ask__body">
        {request ? <p className="factory-ask__line factory-ask__kept-line">{cardLine}</p>
          : <button type="button" aria-expanded={!folded} onClick={() => setFolded(!folded)} className="factory-ask__line factory-ask__kept-line">{cardLine}</button>}
        <h3 id={headingId} className="code-decision-tray__question">{heading}</h3>
        <div className="factory-ask__rest" hidden={folded}>{rest}</div>
      </div>
    </DecisionTray>
  </article>;
}
