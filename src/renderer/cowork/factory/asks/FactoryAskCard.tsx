import { useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, MessageCircle } from 'lucide-react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { isAntonRefusal, type FactoryAgentInfo, type LaunchResult } from '../../../../shared/factory-launch';
import { waitsInQueue } from '../../../../shared/factory-queued-start';
import { claudeEffortLevels, keepClaudeAlias, resolveClaudeAlias, startHarnessPath, type StartCatalog } from '../start/StartPicks';
import { harnessName } from '../harness/harnessName';
import type { LaunchOpening } from '../start/firstStart';
import { FailedRepositories } from '../start/FailedRepositories';
import { startEndOf, startFailed as startEndFailed, startWaits as startEndWaits } from '../start/handoffStart';
import { ProposalStart, type ProposalRecovery, type AnswerAsk } from '../start/ProposalStart';
import { CancelQueuedStart, EndQueueHolder, queueWords, useCancelQueuedStart } from '../start/QueueLine';
import { endAsksForStart, endReadsSettings, startEndLine } from '../start/startEndWords';
import { startWaitsOnPerson, useKeptStartPick, useStartRecord } from '../start/startRecord';
import { useRepositoryRemoval } from '../start/useRepositoryRemoval';
import type { StartState } from '../start/HostedStartComposer';
import { antonRefusalLine, LaunchRefusalNote } from '../launch/LaunchChecks';
import { useOpenFactoryProjectKinds } from '../projectSettings/FactoryProjectSettings';
import { DecisionTray } from '../../code/DecisionTray';
import { effortLabel } from '../../code/reasoning';
import { ActionBar, shortcutHint, type ActionBarProps, type ActionSpec } from '../../components/ui/ActionBar';
import Button from '../../components/ui/Button';
import { Tab, TabList, Tabs } from '../../components/ui/Tabs';
import { Tooltip } from '../../components/ui/Tooltip';
import { Input, Textarea } from '../../components/ui/Input';
import { usesMacShortcuts } from '../../lib/shortcutLabel';
import { oneLineText } from '../../../../shared/factory-one-line';
import {
  ANSWERED_ON_PAGE_REASON, FINAL_HANDOFF_WITHDRAWAL, LIBRARY_MAX_BODY_BYTES, LINEAR_ANSWER_REFUSALS, LINEAR_DECISIONS, LINEAR_DESCRIPTION_MAX_CHARS, LINEAR_TITLE_MAX_CHARS,
  PLAN_NOTE_MAX_CHARS, PLAN_RESTART_UNAVAILABLE, type WorkItemMode,
} from '../../../../shared/factory-contract';
import {
  agentProposal, answerableNow, ASK_REOPEN_REASONS, askProjectionKey, hasOpeningSequence, isAgentQuestion, isAntonAsk, isDraftPrAsk, isEngineAsk,
  isHookPlan, isHookQuestion, isPageQuestion, isRepositoryAddAsk, LASTING_ALLOWS, optionValue, takesTypedAnswer, type AskAnswer, type AutoStartHold, type FactoryAsk, type LinearTicketDraft, type PlanAnswer,
  type QuestionReply, type RuleItem,
} from './types';
import { LinearTicketForm, LinearWritePreview, TicketBehindNotice } from './LinearWritePreview';
import { DraftPrFailureText, DraftPrLines } from './DraftPrLines';
import { PermissionChoices, PermissionRequest } from './PermissionChoices';
import { AutoTag, autoTagKind, TaggedLine } from './AutoTag';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { saveOpenPageEdit } from '../library/PageEditor';
import { formatMegabytes } from '../library/sourcePages';
import { AnswerNotSent, answeredClosedAsk, AskAnswerRefused, findingsWriteRefused, startDraftRefusal } from './useFactoryAsks';
import { QuestionHunks } from './QuestionHunks';
import {
  approvePlanLabel, askHeadings, askTabOnly, buildsAfterPlan, draftPrQuestionText, grantQuestion, hookPlanWords, hookQuestionHeading, lonePath, nodeText,
  oneLine, repositoryAddQuestion, shortLine, showsPlan, type AskAgentRow, type AskHeadings,
} from './askHeading';
import { AskRefusal, AskRowRefusal } from './AskRefusal';
import {
  answerChord, AskButtons, AskDetails, AskRow, AskRowIcon, DetailsActions, isRowKey, isRowStartKey, RowStartButton, startFromRow, StartOffNote,
  useKeptContent, type AskButtonsProps,
} from './AskRow';
import { PlanBox, PlanLineWait, planFirstLine, PlanPickRows, planRestartLine, UntypedNoteAlert } from './PlanAsk';
import { ScrollBox } from './ScrollBox';
import { AskText, LegendText, OptionText, optionNaming } from './AskText';
import { KeptAskCard } from './KeptAskCard';
import { dropOlderTicketDrafts, ticketEditOn, useAskDraft, useLinearTicketDraft, usePlanRowsDraft } from './askDrafts';
import { openingPlanRows, planRestart } from './planRestart';
import { openFactoryAgentPage } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import { closedAt } from './useAnswerHistory';
import { useFactoryMemorySample } from '../useFactoryMemorySample';
import { answerTimeLabel, dateTitle, dayLabel, pickParts, type Translate } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import type { AnsweredPick, FlowAgent, WorkKind } from '../../../../shared/factory-contract';
import { writesCode } from '../../../../shared/factory-worktree';
import { isOneOf } from '../../../../shared/factory-contract';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { workWordKey } from '../inbox/stageState';
import { useWorkItemActions } from '../keys/workItemActions';
import { chooseNextPick, dropSignOffStart, requestSignOffStart, useChosenNextPick, useRepositoryQuestion, type SignOffStartRequest } from './signOffStarts';
import { NextAgentNotes, useNextAgentChecks } from './NextAgentChecks';
import { SignOffBefore, useSignOffChecks } from './SignOffBefore';
import { folderStoppedRedo, SentBackCards } from './SentBackCards';
import { dropStopHereFailure, recordStopHereFailure, type StopHereFailureCause } from './stopHereFailures';
import {
  HandOffActions, HandOffForward, HandOffSendBack, NextPicksPill, ReplacesEditLine, sendBackWords, signOffLabel, signOffTooltip, stopHereConfirmed, StopHereDialog, stopHereSkips,
  type HandOff, type SendBackReport,
} from './SignOffControls';
import './ask-cards.css';
import '../start/start-box.css';
import { AskCardsInFull } from './askCardsInFull';
import { AskCardCompact } from './askCardCompact';
import { StageLineContext } from './stageLine';
import { StageStartContext } from './stageStart';

export interface AskCardProps extends StartCatalog {
  recovery?: ProposalRecovery;
  ask: FactoryAsk;
  /** For a coordinator's proposal of a later agent, its work item's open
   * hand-off to that agent (`coordinatorRoute`): the card's Start answers it. */
  route?: FactoryAsk | null;
  /** The list that draws the card (FactoryAskCards), which a sign-off's click
   * names to the start it asks for. */
  list?: string;
  agent?: string;
  /** The asking agent's row, where the caller holds it: a Claude Code agent's
   * own plan reads its kind for its buttons and its picks for its effort. */
  agentRow?: AskAgentRow;
  workItem?: string;
  /** The work item's mode, where the caller holds it: in Auto, an open ask's
   * line ends with whether Auto answers it or it needs you (AutoTag). */
  workItemMode?: WorkItemMode;
  onAnswer: AnswerAsk;
  onStarted?: (agent: FactoryAgentInfo) => void;
  onOutcome?: (result: LaunchResult) => void;
  onOpenTerminal: (sessionId: string, projectId: string) => void;
  onOpenAgent?: (sessionId: string, projectId: string) => void;
  /** Set by the agent's own views, where the card offers no Open the agent
   * beside its buttons. */
  inAgentView?: boolean;
  /** On a queued ask, brings the earlier ask that holds it into view, where
   * the same list shows that ask: the line that says why its answers are off
   * then links to it. */
  onShowEarlierAsk?: () => void;
  /** The paths the other open asks of the same agent name, which a
   * permission row's line tells its own path apart from (pathParts). */
  otherPaths?: readonly string[];
  /** Opens a page question's Library page at its item's line; without it the card offers no Open the finding. */
  onOpenPage?: OpenLibraryTab;
  /** Only the visible view announces when the same ask appears in several views. */
  announce?: boolean;
  /** The card sits above its agent's live Terminal: it offers no Open Terminal,
   * and a card it can answer says the Terminal below takes the answer too. */
  terminalBelow?: boolean;
  /** `row`: one row with the card's main buttons and Details, which opens
   * the whole card in a popup (AskRow). The agent page and the work item page
   * show open asks so. `line`: a sign-off's hand-off at the end of the work
   * item page's stage line (StageLine), its row's buttons with no Details
   * button, whose Details the line's Sign-off step opens. `history`: one line
   * of History, with when the ask closed and how, and Details read-only, as
   * the ask was when it closed. */
  layout?: 'card' | 'chat' | 'row' | 'line' | 'history';
  /** A kept Start that failed after its ask closed: the row shows it as an
   * error, and Retry opens Details, where the Start's own Retry sits. An
   * Anton refusal names itself on the row, with no Retry. */
  keptError?: Pick<StartState, 'antonRefusal'> | null;
  /** What the kept Start's failure adds in Details, such as its refusal. */
  keptNote?: ReactNode;
  /** Whether the row shows an error, so the list puts it first. */
  onErrorChange?: (error: boolean) => void;
}

/* The Details popup's tabs: the hand-off or plan text, and the checks before
   the next agent starts. */
type DetailsTab = 'text' | 'checks';
/* What takes the focus as Details opens, by what opened it: Details' Sign
   off, which takes ⌘↵; the redo's start line; the note a Deny goes with; a
   Linear ticket's title; or the + Add of a start that needs a repository. */
const DETAILS_FOCUS = {
  primary: '.factory-ask-details__actions button[aria-keyshortcuts="Meta+Enter"]',
  startLine: '.factory-handoff__line textarea',
  note: 'textarea.factory-ask__note-input',
  ticket: '.factory-ask__linear-preview input',
  repositories: '.factory-wi-repos__add',
};
type DetailsFocus = keyof typeof DETAILS_FOCUS;

/* The seconds left until `expiresAt`, or null while the ask has none. A held
   question gets its deadline while its card is on screen, so a new deadline
   reads the clock at once, before the first paint. */
function useDeadline(expiresAt: string | null) {
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => {
    if (!expiresAt) return;
    const deadline = Date.parse(expiresAt);
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (time >= deadline) clearInterval(timer);
    };
    const timer = setInterval(tick, 1000);
    tick();
    return () => clearInterval(timer);
  }, [expiresAt]);
  return expiresAt ? Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000)) : null;
}

type AnnouncementState = NonNullable<FactoryAsk['announcementState']>;
// Standalone consumers can share one projection object. Store-backed cards
// use the stable history that useFactoryAsks keeps for each open ask instead.
const standaloneAnnouncements = new WeakMap<FactoryAsk, AnnouncementState>();

/* The announcement this ask is due in every view, marking it made: the last
   minute's once the ask has one, else its opening, or null once both are
   made. A deadline that More time moved has a last minute of its own, due
   again; the same deadline's is made once, however many copies tick. */
function claimAnnouncement(ask: FactoryAsk, minute: boolean): 'minute' | 'opened' | null {
  let entry = ask.announcementState ?? standaloneAnnouncements.get(ask);
  if (!entry) {
    entry = { opened: false, minute: false };
    standaloneAnnouncements.set(ask, entry);
  }
  if (entry.minute && entry.minuteDeadline !== ask.expires_at) entry.minute = false;
  if (minute && !entry.minute && ask.handoff?.kind !== 'final') {
    entry.opened = true;
    entry.minute = true;
    entry.minuteDeadline = ask.expires_at ?? undefined;
    return 'minute';
  }
  if (entry.opened) return null;
  entry.opened = true;
  return 'opened';
}

/* Makes the ask's opening due again, for one whose Start waits by itself: it
   says so once more when it needs the person. */
function unclaimAnnouncement(ask: FactoryAsk): void {
  const entry = ask.announcementState ?? standaloneAnnouncements.get(ask);
  if (entry) entry.opened = false;
}

/* A withdrawn ask's label, by the reason the sidecar wrote. The keys include
   each reason the sidecar writes when it withdraws a Codex engine's ask or
   supersedes a draft PR hook ask: EngineWithdrawal in cowork-server's
   cowork/factory/contract.py, which ENGINE_WITHDRAWALS mirrors.
   FactoryAskCards.test.tsx checks that each one has its own label. */
const withdrawalLabels = new Map([
  ['Cowork restarted', 'restarted'],
  ['Agent ended', 'agentEnded'],
  ['Conversation ended', 'conversationEnded'],
  ['Agent interrupted', 'agentInterrupted'],
  ['Agent relaunched', 'agentRelaunched'],
  ['Agent stopped', 'agentStopped'],
  ['Agent failed', 'agentFailed'],
  ['Hold lost', 'holdLost'],
  ['Answer source unconfirmed', 'answerUnconfirmed'],
  ['A newer version of the page is available', 'pageSuperseded'],
  /* The user answered a page question's item on the page itself. */
  [ANSWERED_ON_PAGE_REASON, 'answeredOnPage'],
  /* The go check (cowork-server's use_go, cowork/factory/launches.py)
     closes a first agent's proposal, the Start box's or a coordinator's,
     whose work item changed after the click: another agent started it, or
     its kind of work changed. It also closes one whose work item closed. */
  ['go_changed', 'workItemChanged'],
  ['go_work_item_closed', 'workItemClosed'],
  ['Agent withdrew the request', 'engineWithdrew'],
  ['Approval could not start', 'engineFailed'],
  ['Agent withdrew the question', 'questionCanceled'],
  /* A pr_create_draft call withdraws an older Claude Code hook ask for the
     same draft when the agent's retry raised a newer one, which answers the
     call (cowork-server's DraftPrCalls._admit, cowork/factory/draft_prs.py). */
  ['Superseded by a newer request', 'superseded'],
  /* The sidecar withdraws a writer's open Plan ask when the writer reports a
     revised plan (cowork-server's _plan_submission, cowork/factory/handoffs.py). */
  ['Plan revised', 'planRevised'],
  /* The sidecar withdraws a Codex tab writer's open Plan ask when the tab
     moves to another conversation, as after /new, since the approval only
     covers the conversation the plan was reported in (cowork-server's
     withdraw_hosted_plan_on_conversation_change, cowork/factory/handoffs.py). */
  ['Conversation changed', 'conversationChanged'],
  /* The tab's MCP client canceled a draft PR or Linear call while its card
     was open, as the user's Esc does (REQUEST_CANCELED in cowork-server's
     cowork/factory/ask_broker.py). */
  ['Request canceled', 'requestCanceled'],
  /* Another PermissionRequest hook of the user's, such as a plugin's,
     denied a Claude Code call while its card had no answer sent
     (DENIED_BY_ANOTHER_HOOK in cowork-server's cowork/factory/ask_broker.py). */
  ['Denied by another hook', 'deniedByAnotherHook'],
  /* Dismiss closed a kept card whose line was already queued
     (DISMISSED_WHILE_SENT in cowork-server's cowork/factory/ask_broker.py). */
  ['Dismissed', 'dismissed'],
  /* The sidecar closes a flow's last agent's hand-off as it records it, so
     its closing note asks nothing and waits only in History. */
  [FINAL_HANDOFF_WITHDRAWAL, 'workDone'],
]);

/* Why the card's answer didn't go through, by the message each shows. The
   sidecar refuses Not now on a proposal whose go already moved its work item
   to In progress (cowork-server's answer_first_proposal,
   cowork/factory/start_box.py), and only Start goes on from there. It refuses
   a page question's answer with `ask_closed` once the item is no longer open,
   and with a `page_file_*` reason when the page's file holds what Cowork can't
   write to (cowork-server's AskBroker._reserve, cowork/factory/ask_broker.py).
   An Anton ask's More time that the sidecar didn't take has its own message.
   Plan's Sign off saves the plan to the work item's User story in the
   answer's own write, and a ticket's Create saves the user's edit there. The
   sidecar refuses either with the Library's code when the page can't take the
   text (startDraftRefusal). Each such code has its own message, under the
   code's name (START_DRAFT_SIGN_OFF_REFUSALS). So does each code with which
   the sidecar refuses a Linear card's approval (LINEAR_ANSWER_REFUSALS), and
   a ticket's card has its own words for `linear_changed`, since it follows
   the User story and can go again. `storyUnsaved` sent nothing: the window
   holds an edit of the User story that didn't save first (send). */
const failureMessages = {
  notSent: 'asks.answerFailed',
  itemStarted: 'asks.notNowItemStarted',
  closed: 'asks.pageQuestion.closed',
  pageFile: 'asks.pageQuestion.fileRefused',
  moreTime: 'asks.anton.moreTimeFailed',
  planPicks: 'asks.plan.picksUnavailable',
  page_file_not_text: 'asks.draftRefusals.page_file_not_text',
  page_file_link: 'asks.draftRefusals.page_file_link',
  page_file_too_large: 'asks.draftRefusals.page_file_too_large',
  invalid_argument: 'asks.draftRefusals.invalid_argument',
  page_file_unreadable: 'asks.draftRefusals.page_file_unreadable',
  not_found: 'asks.draftRefusals.not_found',
  linear_changed: 'asks.linear.refusals.linear_changed',
  ticket_changed: 'asks.linear.refusals.ticket_changed',
  linear_text_refused: 'asks.linear.refusals.linear_text_refused',
  storyUnsaved: 'handoff.storyUnsaved',
} as const;
type AnswerFailure = keyof typeof failureMessages;
/* The failures the same answer can get past when sent again. The others are
   refusals that stand: a row's Details shows them, with what the user can
   do instead. A refused Sign off of Plan's draft stands until the user
   fixes the User story, and its Sign off stays on for that try. */
const RESENDABLE_FAILURES: ReadonlySet<AnswerFailure> = new Set(['notSent', 'moreTime', 'storyUnsaved']);
const PAGE_FILE_REASONS = new Set(['page_file_unreadable', 'page_file_link', 'page_file_too_large', 'page_file_not_text']);

/* The message of a failed answer. Two of Plan's refused Sign offs name
   the Library's limit on a page's text. */
function failureText(failure: AnswerFailure, t: Translate): string {
  return t(failureMessages[failure], { limit: formatMegabytes(LIBRARY_MAX_BODY_BYTES, 1024 * 1024, currentLocale()) });
}

function answerFailure(ask: FactoryAsk, body: AskAnswer, cause: unknown, coordinatorProposal: boolean): AnswerFailure {
  if ('more_time' in body) return 'moreTime';
  if (!(cause instanceof AskAnswerRefused)) return 'notSent';
  /* The sidecar can't hold the agent for the picks the approval sent, so
     nothing was approved, and the plan's ask stays open. */
  if (cause.status === 409 && cause.bodyReason === PLAN_RESTART_UNAVAILABLE) return 'planPicks';
  if (coordinatorProposal) {
    return 'decision' in body && body.decision === 'not_now' && cause.detail === 'invalid_start_proposal' ? 'itemStarted' : 'notSent';
  }
  /* The type checker holds each code of START_DRAFT_SIGN_OFF_REFUSALS and of
     LINEAR_ANSWER_REFUSALS to a message here. */
  if (findingsWriteRefused(cause)) return 'pageFile';
  const draftRefusal = startDraftRefusal(ask, body, cause);
  if (draftRefusal) return draftRefusal;
  const linearRefusal = ask.linear_write ? LINEAR_ANSWER_REFUSALS.find(code => code === cause.bodyReason) : undefined;
  if (linearRefusal === 'linear_changed' && ask.linear_write?.kind === 'ticket') return 'ticket_changed';
  if (linearRefusal) return linearRefusal;
  if (!isPageQuestion(ask) || cause.status !== 409) return 'notSent';
  if (cause.bodyReason === 'ask_closed') return 'closed';
  return cause.bodyReason && PAGE_FILE_REASONS.has(cause.bodyReason) ? 'pageFile' : 'notSent';
}

/* The sidecar refused a hand-off's answer with `ask_reopened`: what its
   answers lead to changed after it opened, as when the person changed the
   work item's kind or its repositories, or its User story got a new version.
   The sidecar opened it again with a new opening (cowork-server's
   cowork/factory/handoff_answers.py). The person's click did nothing, and the
   reopened ask redraws the buttons. */
function handoffReopened(ask: FactoryAsk, cause: unknown): boolean {
  return ask.handoff != null && cause instanceof AskAnswerRefused && cause.status === 409 && cause.bodyReason === 'ask_reopened';
}

/* The User story, where the answer needs the user's edits of it saved first:
   Plan's Sign off or Stop here, whose signed plan becomes its text, and a
   ticket's Create, whose card shows its text. */
function storyToSave(ask: FactoryAsk, { body, intent }: SentAnswer, inbox: InboxSnapshot | null): string | null {
  const signsOffPlan = intent !== 'send' && ask.handoff?.flow_agent === 'start_work';
  const createsTicket = ask.linear_write?.kind === 'ticket' && 'decision' in body && body.decision === 'allow_once';
  if (!signsOffPlan && !createsTicket) return null;
  return inbox?.work_items.find(item => item.id === ask.work_item_id)?.notes_page_id ?? null;
}

/* An answer the card sent, and what sent it, which Retry does again
   (answerAgain): a plain send, a Sign off with its next agent's start, or a
   Stop here with its close. */
interface SentAnswer {
  body: AskAnswer;
  intent: 'send' | 'sign_off' | 'stop_here';
}

/* Whether an answer ends a sentence of its own, so a page question's answered
   card adds no full stop after it. */
const ENDS_SENTENCE = /[?!\u2026\uff1f\uff01]$/u;

/* The answer as a page question's answered card quotes it: the card's
   sentence adds the full stop, so the answer's own is dropped. */
function quotedAnswer(text: string): string {
  return text.trim().replace(/[.\u3002]+$/u, '');
}

/* A Plan ask the sidecar opened for an agent's plan (cowork-server's
   _plan_submission, cowork/factory/handoffs.py). */
function sidecarPlanAsk(ask: FactoryAsk) {
  return ask.source === 'sidecar' && ask.kind === 'plan_review' && ask.handoff?.kind === 'plan';
}

/* The Plan asks the sidecar takes Approve plan on: the ones it opened itself,
   for a Build plan with parts, and for any plan a hosted or engine Codex writer
   reports, split or not (cowork-server's cowork/factory/handoff_answers.py _decide). */
export function approvablePlan(ask: FactoryAsk, handoff: NonNullable<FactoryAsk['handoff']>) {
  return sidecarPlanAsk(ask) && (
    (handoff.flow_agent === 'build' && Boolean(ask.parts?.length))
    || ((ask.harness === 'codex_engine' || ask.harness === 'codex_tab') && writesCode(handoff.flow_agent)));
}

/* A Linear ask's decision as the sidecar records it, or null for any other
   ask. This window closes its own answer before it reads that record, with
   the decision it sent, allow_once or deny. */
function linearDecision({ linear_write: write, decision }: FactoryAsk) {
  if (!write) return null;
  const approved = LINEAR_DECISIONS[write.kind];
  if (decision === 'allow_once' || decision === approved) return approved;
  return decision === 'deny' || decision === 'not_now' ? 'not_now' : null;
}

function stateLabel(ask: FactoryAsk, tabOnly: boolean, elapsed: boolean) {
  if (ask.state === 'withdrawn') {
    /* No engine is involved when a Linear ask's agent stops its call. The
       sidecar closes both with one reason. */
    if (ask.linear_write && ask.withdrawal_reason === 'Agent withdrew the request') return 'agentWithdrew';
    return withdrawalLabels.get(ask.withdrawal_reason ?? '') ?? 'withdrawn';
  }
  if (ask.state === 'answered' && ask.linear_write) return linearDecision(ask) ?? 'answered';
  /* A repository_add ask's Allow adds the repository for good, so it never reads "once". */
  if (ask.state === 'answered' && ask.kind === 'repository_add') {
    if (ask.decision === 'allow_once') return 'allowedByYou';
    if (ask.decision === 'deny') return 'denied';
  }
  if (ask.state === 'answered' && (ask.kind === 'permission' || isDraftPrAsk(ask))) {
    if (ask.decision === 'allow_once') return 'allowed';
    if (isOneOf(LASTING_ALLOWS, ask.decision)) return 'remembered';
    if (ask.decision === 'deny') return 'denied';
  }
  /* A coordinator's proposal closed with Not now; a hand-off's Not now holds its work. */
  if (ask.state === 'answered' && ask.kind === 'next_agent' && ask.decision === 'not_now' && !ask.handoff) return 'notStarted';
  if (ask.state === 'answered' && ask.answered_in === 'auto') return 'answeredByAuto';
  /* Anton's chat and the agent's page both answer an Anton ask with no
     source, so the sidecar closes it as answered on the agent's page
     (`answered_in_tab`). Either way the user answered it there, and Anton
     did not move on without them. */
  if (ask.state === 'answered_in_tab' && isAntonAsk(ask)) return 'answeredInChat';
  if (ask.state === 'open') {
    /* An ask whose prompt still shows after its Allow keeps `sent_at`, and it
       waits on the user in the Terminal. */
    if (ask.sent_at && ask.terminal_reason !== 'still_asks') return 'sent';
    if (tabOnly && (isEngineAsk(ask) || isAntonAsk(ask))) return 'onAgentPage';
    /* A hook's draft PR or Linear ask: the Terminal's allow only lets the
       call reach the tool, which then takes the ask over and waits for the
       approval here. */
    if (tabOnly && !ask.secret && isDraftPrAsk(ask)) return 'draftPrTerminal';
    if (tabOnly && !ask.secret && ask.linear_write) return 'linearTerminal';
    if (tabOnly) return 'terminal';
    if (elapsed) return 'timeUp';
  }
  return ask.state;
}

/* How History names each decision the sidecar records on an ask, and the
   color its answer takes: green for a go, amber for an answer that
   holds or redoes the work, and red for a refusal. */
const HISTORY_DECISIONS: Readonly<Record<string, AnswerTone>> = {
  allow_once: 'go', allow: 'go', deny: 'refused', start: 'go', not_now: 'held', sign_off: 'go', send_back: 'held', stop_here: 'held',
  ...Object.fromEntries(LASTING_ALLOWS.map(decision => [decision, 'go'])),
  plan_accepted: 'go', continue_step: 'go',
  rerun: 'held', approve_review_edits: 'go', keep: 'go', revert: 'refused', end_agent: 'refused', keep_running: 'held',
  save: 'go', edit: 'go', drop: 'refused',
  create_ticket: 'go', create_sub_issues: 'go', update_issue: 'go',
  /* A kept card's: Dismiss, and the line Ask again or Answer typed. */
  dismiss: 'refused', ask_again: 'held', answer: 'go',
};
export type AnswerTone = 'go' | 'held' | 'refused' | 'neutral';

/* "Claude · MindsHub · Sonnet 5.5 · Medium": the pick a Start started its
   agent with, its harness named as the harness menu names it. */
function pickAnswer(pick: AnsweredPick, t: Translate, models: AskCardProps['models']): string {
  const effortName = pick.effort ? t('effort.levels.' + pick.effort, { ns: 'models', defaultValue: pick.effort }) : null;
  return pickParts({ harness: pick.harness, model: pick.model, harnessName: harnessName(t, pick.harness, pick.launch_mode), effortName }, models)
    .filter(Boolean).join(' · ');
}

/* A rule card's answer: the sidecar records each rule's choice on the rule
   (`rules[].decision`), never on the ask. Every rule dropped reads Dropped,
   any rule edited reads Edited and saved, and the rest Saved. */
function ruleCardDecision(rules: readonly RuleItem[] | undefined): string {
  if (!rules?.length) return '';
  if (rules.every(rule => rule.decision === 'drop')) return 'drop';
  return rules.some(rule => rule.decision === 'edit') ? 'edit' : 'save';
}

/** How a closed ask ended, in History's words, and the color its answer
 * takes. A question names the option picked, and an answer typed in your own
 * words only as such, since the sidecar keeps its length alone. So does a
 * question answered in the agent's own Terminal or chat, whose harness
 * reported its option (an Anton label) or its typed length; with neither, it
 * reads as its state. Auto's answer says so. */
export function historyAnswer(ask: FactoryAsk, t: Translate, models?: AskCardProps['models']): { text: string; tone: AnswerTone } {
  /* A repository_add ask's Allow reads Allowed, since the repository stays for the work item. */
  const decision = ask.kind === 'rule_proposal' ? ruleCardDecision(ask.rules)
    : ask.kind === 'repository_add' && ask.decision === 'allow_once' ? 'allow' : linearDecision(ask) ?? ask.decision ?? '';
  const answeredQuestion = ask.kind === 'question'
    && (ask.state === 'answered' || (ask.state === 'answered_in_tab' && Boolean(decision || ask.answer_chars)));
  let answer: { text: string; tone: AnswerTone };
  if (answeredQuestion) {
    answer = { text: decision || t(ask.answer_text || ask.answer_chars ? 'history.answers.own' : 'asks.states.answered'), tone: 'neutral' };
  } else if (ask.state !== 'answered') answer = { text: t('asks.states.' + stateLabel(ask, false, false)), tone: 'neutral' };
  else if (decision === 'start' && ask.go_pick) answer = { text: pickAnswer(ask.go_pick, t, models), tone: 'neutral' };
  /* A Deny's note stays with the agent: History keeps only that one was sent. */
  else if (decision === 'deny' && ask.kind === 'permission' && ask.answer_chars) answer = { text: t('history.answers.denyWithNote'), tone: 'refused' };
  else if (Object.hasOwn(HISTORY_DECISIONS, decision)) answer = { text: t('history.answers.' + decision), tone: HISTORY_DECISIONS[decision] };
  else answer = { text: t('asks.states.answered'), tone: 'neutral' };
  return ask.answered_in === 'auto' ? { ...answer, text: t('history.byAuto', { answer: answer.text }) } : answer;
}

/* History's kind column: the card's kind, except that a Start box's or a
   coordinator's proposal reads Picks, as the boards draw them. */
function historyKind(ask: FactoryAsk, t: Translate): string {
  if (ask.kind === 'next_agent' && !ask.handoff) return t('history.kinds.picks');
  return t('asks.kinds.' + ask.kind);
}

/* The go record of a next-agent ask whose Start started its agent: the go
   check claimed a session for it, which a reopened ask clears. A go that a
   setup refusal holds keeps the card's Retry, and a go that never launched
   keeps its Start. */
function startedGo(recovery: ProposalRecovery | undefined): (LaunchOpening & { session_id: string }) | null {
  if (!recovery || recovery.held) return null;
  const { record } = recovery;
  return record.session_id ? { ...record, session_id: record.session_id } : null;
}

/* A past time on an ask card, as dayLabel writes it, with the full date and
   time on hover: "today, 1:14 AM", "Tue, Dec 1" or "Dec 1, 2025", or, in
   the work item's answers column (`clockToday`), as answerTimeLabel writes
   it: "10:52 AM", "Mon" or "Nov 30". It reads
   the clock each minute, so a card that stays open past midnight moves
   "today" to the weekday. `words` puts the day in a line, such as "Expired
   {time}". */
function PastTime({ at, className, words, clockToday = false }: {
  at: string; className?: string; words?: (day: string) => string; clockToday?: boolean;
}) {
  const now = useNow(60_000);
  const locale = currentLocale();
  const day = clockToday ? answerTimeLabel(at, now, locale) : dayLabel(at, now, locale);
  const fullDate = dateTitle(at, locale);
  return <time className={className} dateTime={at} title={fullDate} aria-label={clockToday ? fullDate : undefined}>{words ? words(day) : day}</time>;
}

/* An Anton ask's lines, by what Anton does once its wait runs out. On a
   question it asked, Anton is told no answer came and ends its turn; on a
   write it asked to approve, Anton goes on without the change. The open card
   says how long Anton still waits, and the expired row says when the wait ran
   out and what Anton did. */
interface AntonLines {
  waits: string;
  expired: string;
}
const ANTON_LINES: Partial<Record<NonNullable<FactoryAsk['expiry_effect']>, AntonLines>> = {
  model_told: { waits: 'asks.anton.waitsQuestion', expired: 'asks.anton.expiredQuestion' },
  deny: { waits: 'asks.anton.waitsApproval', expired: 'asks.anton.expiredApproval' },
};

/* Stands in for an expired engine approval's command in the translated
   heading, so the command renders as code wherever the locale puts it. */
const COMMAND_SLOT = '\u0000';

/* The expired row is one line tall, so it names a command by its first line
   and says whether the command goes on past it. */
function commandFirstLine(command: string): [line: string, more: boolean] {
  const [line, ...rest] = command.trim().split(/\r\n|\r|\n/);
  return [line, rest.length > 0];
}

/* Whether `text` holds more than `max` code points, as the sidecar's models
   count them. */
function overLimit(text: string, max: number): boolean {
  return text.length > max && Array.from(text).length > max;
}

/* A card's link to its whole summary or question in a popup, as a row's
   Details opens it. The link is named after the card's question, whose id is
   `questionId`, as a row's Details is named after its row. */
function DetailsLink({ questionId, onDetails }: { questionId: string; onDetails: () => void }) {
  const { t } = useTranslation('factory');
  const detailsId = useId();
  return <Button variant="link" id={detailsId} className="factory-ask__read-whole" aria-haspopup="dialog"
    aria-labelledby={`${detailsId} ${questionId}`} onClick={onDetails}>{t('asks.rows.details')}</Button>;
}

/* A hand-off's, a declared stop's or a question's text on its card, under the
   heading or in a hand-off's fold, in a box named `label` that scrolls on its
   own (ScrollBox). In the window's smallest size the box is about 96 px tall,
   so while it cuts the text, a Details link under it opens the whole summary
   (DetailsLink). */
function SummaryBox({ label, text, id, questionId, onDetails }: {
  label: string; text: string; id?: string; questionId: string; onDetails: () => void;
}) {
  return <ScrollBox label={label} className="factory-ask__summary factory-ask-details__text"
    frameClassName="factory-ask__summary-frame" id={id} text={text}
    more={<DetailsLink questionId={questionId} onDetails={onDetails} />}>
    <AskText text={text} headingShift={3} />
  </ScrollBox>;
}

/* A hand-off's summary on a card that proposes its next agent, under the
   card's Start box: a Hand-off disclosure, open until the user closes it,
   which shows the summary as Markdown, without the line the card's question
   says, in the box a sign-off card's text scrolls in (SummaryBox). The
   boards draw a next-agent card's summary open, so the fold starts open.
   Start stays above it, so closing it never moves Start. */
function HandoffFold({ text, questionId, onDetails }: { text: string; questionId: string; onDetails: () => void }) {
  const { t } = useTranslation('factory');
  const [open, setOpen] = useState(true);
  const textId = useId();
  return <div className="factory-ask__fold">
    <button type="button" className="factory-ask__fold-toggle" aria-expanded={open} aria-controls={open ? textId : undefined}
      onClick={() => setOpen(shown => !shown)}>
      <ChevronDown aria-hidden="true" size={13} className="factory-ask__fold-chevron" />{t('asks.details.handoff')}
    </button>
    {open && <SummaryBox label={t('asks.details.handoff')} text={text} id={textId} questionId={questionId} onDetails={onDetails} />}
  </div>;
}

/* An ask's question in a Details popup, with the text of a question of more
   than one line under it. The popup scrolls, so the text takes no box of its
   own. `id` names the question for the choices under it. */
function DetailsQuestion({ headings, id }: { headings: AskHeadings; id?: string }) {
  if (!headings.question) return null;
  return <>
    <h3 id={id} className="code-decision-tray__question">{headings.question}</h3>
    {headings.questionText && <div className="factory-ask-details__text"><AskText text={headings.questionText} headingShift={3} /></div>}
  </>;
}

/* The input added to a Claude Code plan as Approve plan and Keep planning
   send it, and whether it runs past the sidecar's bound. */
interface PlanInput {
  text: string;
  tooLong: boolean;
}

/* Bounds the input as it is sent, trimmed, so the bound that holds the
   answers is the one the sidecar applies to the words it gets. */
function planInput(note: string): PlanInput {
  const text = note.trim();
  return { text, tooLong: overLimit(text, PLAN_NOTE_MAX_CHARS) };
}

/* Shared by the open row, its Details and the full card. Read the Settings
   opener only for an actual hold. */
function AutoStartHoldLine({ reason, agent, kind, projectId }: {
  reason: AutoStartHold; agent: FlowAgent; kind: WorkKind; projectId: string | null;
}) {
  const { t } = useTranslation('factory');
  const openKinds = useOpenFactoryProjectKinds();
  const kindName = t('startBox.kindLabels.' + kind);
  return <p className="m-0 text-sm text-ink-2">
    {t('launch.autoStartHold.' + reason, { agent: t('writers.' + agent, { ns: 'factoryLibrary' }), kind: kindName })}{' '}
    {openKinds && <Button variant="link" className="factory-launch-checks__action" onClick={() => openKinds(projectId, kind)}>
      {t('launch.autoStartHold.openKind')}
    </Button>}
  </p>;
}

/* The most choices a Claude Code agent's own question offers on its row. */
const ROW_CHOICES_MAX = 4;

/** An ask's card, row or History line. A kept card (`kept_ask`) draws
 * with KeptAskCard while it shows as a card or a row, with its line's
 * state in History's words once it closes; History draws it as any other
 * ask. */
export function FactoryAskCard(props: AskCardProps) {
  const { t } = useTranslation('factory');
  const { ask, layout = 'card' } = props;
  if (ask.kind !== 'kept_ask' || layout === 'history') return <LiveAskCard {...props} />;
  return <KeptAskCard ask={ask} agent={props.agent} workItem={props.workItem} onAnswer={props.onAnswer} onErrorChange={props.onErrorChange}
    layout={layout === 'line' || layout === 'row' ? 'row' : 'card'} closedLine={ask.state === 'open' ? null : historyAnswer(ask, t).text} />;
}

function LiveAskCard({ ask, route, list, agent, agentRow, workItem, workItemMode, onAnswer, onOpenTerminal, onOpenAgent = openFactoryAgentPage, inAgentView = false, onShowEarlierAsk, otherPaths = [], onOpenPage, onStarted, onOutcome, announce = true, recovery, models, modelMeta, terminalBelow = false,
  layout = 'card', keptError = null, keptNote, onErrorChange }: AskCardProps) {
  const { t } = useTranslation('factory');
  /* The stage line draws a row's buttons, and a row's Details. */
  const inLine = layout === 'line';
  const chatDraft = layout === 'chat';
  const row = layout === 'row' || inLine;
  const history = layout === 'history';
  const [folded, setFolded] = useState(false);
  /* Escape or the summary button folded a Claude Code agent's plan into its
     line, or Open the plan unfolded it: the card that draws next takes the
     focus. */
  const focusPlanCard = useRef(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  /* Edit the note asked for the redo's start line: on the card, the box takes
     focus once it shows; on a row, Details opens with the box focused. */
  const [noteFocus, setNoteFocus] = useState(false);
  /* What takes the focus as Details opens: Sign off, from Plan's Review and
     sign off; or the box an action in the row's menu types in. */
  const [detailsFocus, setDetailsFocus] = useState<DetailsFocus | null>(null);
  /* While the stage line draws this sign-off's buttons, its Sign-off step
     opens the sign-off's Details (StageLine). */
  const stageLine = useContext(StageLineContext);
  useLayoutEffect(() => {
    if (!inLine || !stageLine) return undefined;
    const opener = stageLine.openDetails;
    const openFromLine = () => { setDetailsFocus(null); setDetailsOpen(true); };
    opener.current = openFromLine;
    return () => { if (opener.current === openFromLine) opener.current = null; };
  }, [inLine, stageLine]);
  const [detailsTab, setDetailsTab] = useState<DetailsTab>('text');
  /* A row's Details, opened on the note that goes with a Deny or a Send back. */
  function openNote() {
    setDetailsFocus('note');
    setDetailsOpen(true);
  }
  /* A sign-off's click whose next agent needs a repository first opens that
     agent's card on the question: a row's Details, or the card itself. */
  useRepositoryQuestion(ask, list, () => {
    if (row) {
      /* The sign-off's button left with its row, so the focus comes back to
         this one as Details close. */
      rowElement.current?.focus();
      setDetailsTab('checks');
      setDetailsFocus('repositories');
      setDetailsOpen(true);
      return;
    }
    setFolded(false);
    cardElement.current?.scrollIntoView?.({ block: 'nearest' });
    cardElement.current?.querySelector<HTMLElement>(DETAILS_FOCUS.repositories)?.focus();
  });
  const [startState, setStartState] = useState<StartState | null>(null);
  /* The hand-off's start that runs, or that ended without its agent, whichever
     copy of the card or sender began it (startRecord.ts), and the pick the
     person chose for it. */
  const startRecord = useStartRecord(ask);
  const keptPick = useKeptStartPick(ask);
  const stageStart = useContext(StageStartContext);
  const removal = useRepositoryRemoval(route ?? ask, () => (row && !detailsOpen ? rowElement : cardElement).current);
  const detailsContent = useKeptContent();
  const rowElement = useRef<HTMLDivElement>(null);
  /* The answer Retry sends again after it failed to send, and how. */
  const lastAnswer = useRef<SentAnswer | null>(null);
  /* Every copy of the card shares its note (askDrafts). */
  const [note, setNote] = useAskDraft(ask);
  const [editingNote, setEditingNote] = useState(false);
  const noteInput = useRef<HTMLTextAreaElement>(null);
  const noteTooLong = overLimit(note, PLAN_NOTE_MAX_CHARS);
  useEffect(() => { if (editingNote) noteInput.current?.focus(); }, [editingNote]);
  /* What a sign-off's answers lead to, as the sidecar says (`handoff.then`).
     Without it, the sign-off keeps Sign off's and Send back's own names, and
     its Sign off records no start of the next agent. */
  const signOffThen = ask.handoff?.kind === 'sign_off' ? ask.handoff.then ?? null : null;
  const nextAgent = ask.state === 'open' ? signOffThen?.next_agent ?? null : null;
  /* The work item's kind of work, as the Inbox's snapshot holds it, which orders its stages. */
  const inboxSnapshot = useInboxSnapshot();
  const snapshotItem = inboxSnapshot?.work_items.find(item => item.id === ask.work_item_id);
  const workKind = snapshotItem?.work_kind ?? null;
  /* The next stage's picks pill shows the pick the Sign off starts the next
     agent on: the one the user chose in it, which every copy of the card
     shows (signOffStarts), else the one the sidecar says the opened ask
     would propose (`then.next_pick`). Null where the sidecar sent none, and
     the sidecar then decides the pick. */
  const chosenNextPick = useChosenNextPick(ask);
  const nextPick = signOffThen?.next_pick;
  /* Keep the family while the user edits effort or changes sign-in. The
     version that came with it is only a fallback while the menu loads. */
  const preview = nextPick && {
    harness: nextPick.harness, launch_mode: nextPick.launch_mode, model: nextPick.model_alias ?? nextPick.model,
    effort: nextPick.effort, ultracode: nextPick.ultracode,
  };
  const selectedNextPick = nextAgent ? chosenNextPick ?? preview ?? null : null;
  const shownNextPick = selectedNextPick && resolveClaudeAlias(selectedNextPick, { models, modelMeta }, nextPick?.model);
  /* The checks before the next agent starts, which the picks menu shows, and
     a settings file that reads as unknown, which keeps the primary off
     (SignOffBefore). */
  const nextChecks = useSignOffChecks({ ask, nextAgent: askTabOnly(ask) || ask.secret ? null : nextAgent, pick: shownNextPick });
  /* The next agent's launch checks and skill preview, which show under the
     buttons, and which a click sends as seen (NextAgentChecks). */
  const nextStart = useNextAgentChecks({ ask, nextAgent: nextChecks && nextAgent, pick: shownNextPick, workKind, repositories: snapshotItem?.repositories ?? null });
  const nextStartId = useId();
  const { close: closeWorkItem } = useWorkItemActions();
  const [stopping, setStopping] = useState(false);
  const [busy, setBusy] = useState(false);
  /* A refused answer raises no alert, so the live region reads the status the
     card moves to: after moved_on, the store's mark (`movedOn` below), and
     after hold_lost, the sidecar's snapshot, which leaves the ask to the
     agent's page or withdraws it, before or after the 409. */
  const [refused, setRefused] = useState(false);
  const [failure, setFailure] = useState<AnswerFailure | null>(null);
  const [startRefused, setStartRefused] = useState(false);
  const sending = useRef(false);
  const [replies, setReplies] = useState<QuestionReply[]>([]);
  const [pageAnswer, setPageAnswer] = useState('');
  const pageInput = useRef<HTMLTextAreaElement>(null);
  const radioGroupId = useId();
  /* A History row's ids, which name its Details after the row. */
  const historyId = useId();
  const summaryButton = useRef<HTMLButtonElement>(null);
  const seconds = useDeadline(ask.state === 'open' ? ask.expires_at : null);
  const minute = seconds !== null && seconds > 0 && seconds <= 60
    && Date.parse(ask.expires_at!) - Date.parse(ask.opened_at) > 60_000;
  /* More than a minute remains, as after More time moved the deadline. */
  const minuteAhead = seconds !== null && seconds > 60;
  const liveRegion = useRef<HTMLDivElement>(null);
  /* What this copy's live region holds for this ask. */
  const announced = useRef<ReturnType<typeof claimAnnouncement>>(null);
  const cardElement = useRef<HTMLElement>(null);
  /* The stage row's asked card, in its popover or at the Chat's end, never
     folds on Escape: in the popover, Escape closes the popover. */
  const inPopover = useContext(AskCardsInFull);
  /* The stage row's Answer popover and the work item page's Chat tab ask for
     the compact look of a lone one-pick question (compact, below). */
  const compactHost = useContext(AskCardCompact);
  const open = ask.state === 'open';
  /* The sidecar refused an answer to this ask as moved_on: the agent's own
     view answered first. useFactoryAsks keeps the mark while the ask stays
     open, so a card mounted again still reads it. EngineAsks in
     cowork-server's cowork/factory/engine_asks.py closes the ask from the
     engine's record of that answer. */
  const movedOn = open && ask.movedOn === true;
  const engine = isEngineAsk(ask);
  /* Anton's own deadline is the ask's expires_at, which More time moves for
     both, so the card's clock stops its answers as for any other ask. */
  const anton = isAntonAsk(ask);
  /* _can_expire in cowork-server's cowork/factory/ask_broker.py leaves an
     engine ask's deadline to the engine, which counts its own and takes an
     answer past this clock's, as after a sleep, until its record closes the ask. */
  const elapsed = seconds === 0 && !engine;
  const tabOnly = askTabOnly(ask);
  const canAnswer = answerableNow(ask) && !movedOn && !tabOnly && !elapsed && !busy;
  /* The sidecar names the ask that holds this one in queue_blocked_by
     (ask_holders in cowork-server's cowork/factory/ask_broker.py), so the
     card says why its answers are off and names the agent whose earlier ask
     holds it. A Claude Code permission dialog waits only behind its twin
     (_twins there). Every other held ask waits behind its agent's oldest ask
     that the Inbox can answer. */
  const queued = open && ask.queue_blocked && !ask.sent_at && !tabOnly && !movedOn && !elapsed;
  const earlierAskFirst = agent ? t('asks.earlierAskFirst', { agent }) : t('asks.earlierAskFirstUnknown');
  const status = open && !ask.sent_at && movedOn ? 'answered_in_tab' : stateLabel(ask, tabOnly, elapsed);
  /* Why the answers are off, which a ⋯ menu's items say. */
  const offReason = queued ? earlierAskFirst : ask.disconnected ? t('asks.reconnecting') : busy || ask.submitting ? t('tray.sending')
    : status !== 'open' ? t('asks.states.' + status) : undefined;
  const kind = t('asks.kinds.' + ask.kind);
  const label = ask.handoff?.kind === 'final' ? t('writers.' + ask.handoff.flow_agent, { ns: 'factoryLibrary' })
    : agent ? t('asks.agentKind', { agent, kind }) : kind;
  /* The card's headings, which the Inbox's Needs you row repeats (askHeadings). */
  const headings = askHeadings(ask, t, agentRow);
  const { ended: endedSummary, summary, asked, anton: antonHeading } = headings;
  /* A Codex tab asks to run a shell command when the command needs more than
     its sandbox allows, such as network for curl, and an Allow then lets
     Codex run it with that access. The ask carries no reliable flag for this,
     and an ask that a project rule makes Codex raise need not be such a case,
     so the line under the question says "may". It goes with a permission's
     question that names the command (headings.grant), and only while the ask
     is open: once it closes, Codex runs nothing more for it. Allow once and
     Deny point at the line, so a screen reader reads it with them. */
  const outsideSandbox = open && ask.harness === 'codex_tab' && ask.grant?.type === 'command' && Boolean(headings.grant);
  const sandboxLineId = radioGroupId + '-sandbox';
  /* The line under the question that says why a queued ask's answers are
     off, which Allow once and Deny point at before the sandbox line, as a
     row's note does, and Approve plan and Keep planning too. A plan's folded
     line shows it in place of the input's state. */
  const queuedLineId = radioGroupId + '-queued';
  /* A row's note beside its buttons, which they point at (rowNote). */
  const rowNoteId = radioGroupId + '-row-note';
  const antonLines = anton && ask.expiry_effect ? ANTON_LINES[ask.expiry_effect] : undefined;
  const antonWaits = antonLines?.waits;
  /* A coordinator's proposal keeps the coordinator's Start and Not now; a
     hand-off follows its own, even were it to name a proposer. */
  const coordinatorProposal = !ask.handoff && Boolean(ask.proposal?.proposed_by_session_id);
  /* A next-agent ask's Not now, and an ended card's Start and Rerun, carry
     the memory pressure the window read, the same reading a proposal's Start
     sends (HostedStartComposer), so the usage summary counts every answer at
     the level the ask showed. */
  const memory = useFactoryMemorySample(open && ask.kind === 'next_agent' && !tabOnly && !ask.secret);
  const memoryLevel = memory?.level ?? null;
  /* A Linear ask's ticket, sub-issues or update, which its card shows in full
     (LinearWritePreview), and the card's heading, which names that text. */
  const linear = ask.kind === 'reaches_people' ? ask.linear_write : null;
  const linearHeading = linear ? t('asks.linear.heading.' + linear.kind) : '';
  /* The user's text for a ticket, which every copy of the card shares
     (askDrafts), over the User story's text the card shows now. A closed card
     shows what was published instead. */
  const [ticketEdit, setTicketEdit] = useLinearTicketDraft(ask);
  const storyText = linear?.kind === 'ticket' ? linear.description : '';
  const editedTicket = open && ticketEdit ? ticketEditOn(ticketEdit, storyText) : undefined;
  /* An edit made while the User story's change still waits for the user's
     choice stays behind that change. */
  function editTicket({ title, description }: LinearTicketDraft) {
    setTicketEdit({ title, description, from: ticketEdit && editedTicket?.behind ? ticketEdit.from : storyText });
  }
  const focusTicketEdit = useRef(false);
  useLayoutEffect(() => {
    if (!focusTicketEdit.current) return;
    focusTicketEdit.current = false;
    cardElement.current?.querySelector<HTMLInputElement>('.factory-ask__linear-preview input')?.focus();
  }, [ticketEdit]);
  const ticket = linear?.kind === 'ticket' ? editedTicket ?? linear : null;
  const titleTooLong = ticket !== null && overLimit(ticket.title, LINEAR_TITLE_MAX_CHARS);
  const descriptionTooLong = ticket !== null && overLimit(ticket.description, LINEAR_DESCRIPTION_MAX_CHARS);
  /* Create waits for a title and a description within their limits, and for
     the user's choice where the User story changed under their text. */
  const ticketHeld = ticket !== null && (!ticket.title.trim() || !ticket.description.trim() || titleTooLong || descriptionTooLong
    || Boolean(editedTicket?.behind));
  /* The User story holds no text, and the user has typed none on the card, so
     Create waits. The card says so while it takes an answer: an edit on it or
     on the work item's page turns Create on. While the card's fields aren't
     open, the line names the ⋯ menu's item that opens them. */
  const storyEmpty = status === 'open' && ticket !== null && !storyText.trim() && !ticket.description.trim();
  const storyEmptyId = radioGroupId + '-story-empty';
  /* A draft PR ask's push and PR, which its card shows in full (DraftPrLines). */
  const draftPr = isDraftPrAsk(ask) ? ask.draft_pr : null;
  /* A running agent's ask to add one of the Project's repositories to its
     work item, and its line, "Build asks to add mindshub_frontend". */
  const repositoryAdd = isRepositoryAddAsk(ask) ? ask : null;
  const repositoryLine = repositoryAdd ? repositoryAddQuestion(repositoryAdd, t, agentRow) : null;
  const repositoryReason = repositoryAdd?.repository_add.reason.trim() || null;
  /* A Claude Code agent's own plan and question, which its hook opened. */
  const hookPlan = isHookPlan(ask);
  const hookQuestion = isHookQuestion(ask);
  const planWords = hookPlan ? hookPlanWords(t, agentRow) : null;
  const planLive = hookPlan && open && !tabOnly && !ask.secret;
  /* The plan's text shows while it waits, also where only the agent's
     Terminal takes the answer. */
  const planOpenText = hookPlan && open && !ask.secret && ask.plan ? ask.plan : null;
  /* A card shows the plan in full, and Escape or the summary button folds it
     into its line. Where asks show as rows, the row is the line, and its
     Details holds the full plan. */
  const planLine = planLive && folded;
  const planNote = planInput(note);
  const planNoteTooLong = hookPlan && planNote.tooLong;
  /* A Claude Code writer's own plan's Effort and Ultracode rows: what a copy
     of the card changed them to, else what the card opens them on. Every
     copy shares them (askDrafts), so Approve plan on one sends what another
     shows. */
  const [rowsDraft, setRowsDraft] = usePlanRowsDraft(ask);
  const planPicks = planLive ? ask.plan_picks : undefined;
  const planRows = planPicks ? rowsDraft ?? openingPlanRows(planPicks) : null;
  /* A failed Approve plan keeps its input in the plan's note, which stays
     hidden while the plan waits, since the field still holds the words. A
     copy that mounts after the last copy went puts them back in the field. */
  const failedInput = planLive && ask.untypedNote?.outcome.kind === 'answer_failed' ? ask.untypedNote.note : '';
  const restoreFailedInput = useEffectEvent(() => { if (failedInput && !note) setNote(failedInput); });
  useEffect(() => { restoreFailedInput(); }, [failedInput]);
  const mac = usesMacShortcuts();
  const answerShortcut = mac ? 'Meta+Enter' : 'Control+Enter';
  /* A question's, a Claude Code plan's and a Linear card's chord works from
     any field of the card, since a typed answer, the plan's input or the
     ticket's text holds the focus. */
  const chordAnywhere = ask.kind === 'question' || hookPlan || Boolean(linear);

  /* Closing or sending the ask clears what the user picked, and a new opening
     clears an answer that failed, which named the old one. The reset follows
     the props during render, React's pattern for state that follows a prop. */
  const [draftFor, setDraftFor] = useState({ open, sentAt: ask.sent_at, openedSeq: ask.opened_seq });
  if (draftFor.open !== open || draftFor.sentAt !== ask.sent_at || draftFor.openedSeq !== ask.opened_seq) {
    setDraftFor({ open, sentAt: ask.sent_at, openedSeq: ask.opened_seq });
    if (!open || ask.sent_at) setReplies([]);
    if (!open || ask.sent_at || draftFor.openedSeq !== ask.opened_seq) setFailure(null);
  }

  /* Whether an answer can go now: none is on its way, and the ask's deadline hasn't passed. */
  function sendable(): boolean {
    return canAnswer && !sending.current && (engine || !ask.expires_at || Date.parse(ask.expires_at) > Date.now());
  }

  /* A failed answer leaves the user where they typed it. The button that
     sent it was off meanwhile, which drops its focus, so a Linear card takes
     the focus itself, and its chord sends again. */
  function keepAnswerFocus() {
    if (document.activeElement && document.activeElement !== document.body) return;
    if (isPageQuestion(ask)) pageInput.current?.focus();
    else if (linear) cardElement.current?.focus();
  }

  /* Sends the answer, and answers whether the sidecar took it. `intent` is
     what Retry does with the same answer: send it again, sign off again with
     the next agent's start, or stop here again with the close. Each answer
     replaces the Stop here failure an earlier try of the ask left. Plan's
     Sign off or Stop here first saves an open edit of the User story, and
     waits for the save of one that just closed. The sidecar then keeps the
     edit as a version, and opens the sign-off again with the line that says
     the plan replaces it (ReplacesEditLine). A ticket's Create saves the edit
     too. A save that lands moves the page past the `story_version` the click
     names, so the sidecar answers `linear_changed`, and the card shows the new
     text and waits for another click. An edit that can't save sends nothing.
     Neither does a Create while the edit waits beside a newer version: its
     save would leave that version's lines out of the ticket. */
  async function send(body: AskAnswer, intent: SentAnswer['intent'] = 'send'): Promise<boolean> {
    if (!sendable()) return false;
    const answer: SentAnswer = { body, intent };
    sending.current = true;
    lastAnswer.current = answer;
    setBusy(true);
    setFailure(null);
    dropStopHereFailure(ask.ask_id);
    try {
      const story = storyToSave(ask, answer, inboxSnapshot);
      if (story && !await saveOpenPageEdit(story, { overNewer: !ask.linear_write })) {
        setFailure('storyUnsaved');
        keepAnswerFocus();
        return false;
      }
      await onAnswer(ask.ask_id, body);
      return true;
    } catch (cause) {
      /* A refusal because the agent no longer waits is no failure to send.
         After hold_lost, the sidecar has left the ask to the agent's page or
         withdrawn it, and the next snapshot shows which. A hand-off the
         sidecar opened again, because what its answers lead to changed after
         it opened, is no failure either: the card redraws from the reopened
         ask's buttons and waits for a fresh click (handoffReopened). Nor is
         one because the ask had closed, which the note in its place says
         (ReplacedAskNote); a page question says it on its card too. */
      if (cause instanceof AskAnswerRefused && (cause.reason || (answeredClosedAsk(cause) && !isPageQuestion(ask)))) setRefused(true);
      else if (handoffReopened(ask, cause)) return false;
      else {
        setFailure(answerFailure(ask, body, cause, coordinatorProposal));
        /* A Stop here that failed on its way may still have reached the
           sidecar, which then signed the agent off and closed the card with
           no close sent. Its error row shows once no list holds the
           sign-off open. A refusal, or an answer the window never sent,
           left the sign-off open. */
        if (intent === 'stop_here' && !(cause instanceof AskAnswerRefused) && !(cause instanceof AnswerNotSent)) keepStopHereFailure('answer');
        keepAnswerFocus();
      }
      return false;
    }
    finally { sending.current = false; setBusy(false); }
  }

  /* Keeps the error row of this sign-off's Stop here, whose work item
     didn't close (stopHereFailures). */
  function keepStopHereFailure(cause: StopHereFailureCause) {
    const { work_item_id: workItemId, session_id: sessionId, handoff: signedOff, opened_seq: signOffSeq } = ask;
    if (workItemId && sessionId && signedOff?.kind === 'sign_off' && hasOpeningSequence(signOffSeq)) {
      recordStopHereFailure({ ask_id: ask.ask_id, sign_off_seq: signOffSeq, work_item_id: workItemId, session_id: sessionId,
        flow_agent: signedOff.flow_agent, cause });
    }
  }

  /* Sign off, and the next agent's start it leads to: the click records that
     start right before it sends Sign off, on the pick the picks pill shows,
     with the checks the card shows of it, and drops it when the Sign off doesn't go through (signOffStarts). The
     start names no pick only where the sidecar sent no `next_pick`, and the
     sidecar then opens the next agent on its own pick. A sign-off
     that leads to no next agent sends Sign off alone. */
  async function signOff(body: AskAnswer) {
    if (!sendable()) return;
    const { work_item_id: workItemId, session_id: sessionId } = ask;
    /* Changing only effort leaves the suggested model in place. If the
       sidecar drops it on Sign off, that model still needs confirmation. */
    const changedTarget = chosenNextPick && preview && (chosenNextPick.model !== preview.model
      || (chosenNextPick.harness ?? 'claude_code') !== preview.harness
      || (chosenNextPick.launch_mode ?? 'own_login') !== (preview.launch_mode ?? 'own_login'));
    const pick = shownNextPick && selectedNextPick?.model && selectedNextPick.model !== shownNextPick.model
      ? { ...shownNextPick, model_alias: selectedNextPick.model } : shownNextPick;
    const start: SignOffStartRequest | null = nextAgent !== null && workItemId !== null && sessionId !== null
      ? { ask_id: ask.ask_id, project_id: ask.project_id, work_item_id: workItemId, session_id: sessionId, next_agent: nextAgent,
        pick, shown: nextStart.shown, ...(changedTarget && { changed_target: true }) }
      : null;
    if (start) requestSignOffStart({ ...start, ...(list !== undefined && { list }) });
    if (!await send(body, 'sign_off') && start) dropSignOffStart(start.ask_id);
  }

  /* Sends an answer again, as Retry does, as it went the first time: a Sign
     off again with its next agent's start, and a Stop here again with its
     close. */
  function answerAgain({ body, intent }: SentAnswer) {
    void (intent === 'sign_off' ? signOff(body) : intent === 'stop_here' ? stopHere() : send(body));
  }

  /* Approve plan or Keep planning, with the input the user added, if any. */
  /* `restart` goes only with Approve plan: the picks its Effort and
     Ultracode rows hold when they differ from what the agent runs at
     (planRestart). */
  function planAnswer(decision: PlanAnswer['decision']): PlanAnswer {
    const restart = decision === 'plan_accepted' && planPicks && planRows ? planRestart(planPicks, planRows) : undefined;
    return { decision, ...(planNote.text && { note: planNote.text }), ...(restart && { restart }) };
  }
  /* Both answers send the input, so an input past its bound holds both. */
  const planAnswerOff = !canAnswer || planNoteTooLong;

  function replyAt(index: number): QuestionReply {
    return replies.find(reply => reply.index === index) ?? { index, values: [], text: null };
  }

  function setReply(reply: QuestionReply) {
    setReplies(current => [...current.filter(item => item.index !== reply.index), reply]);
  }

  const complete = ask.questions.length > 0 && ask.questions.every((_, index) => {
    const reply = replyAt(index);
    return reply.values.length > 0 || Boolean(reply.text?.trim());
  });

  const pageQuestion = isPageQuestion(ask);
  /* In a host that asks for it, a lone question that takes one pick and
     sends on it draws as the stage's boards draw it: "Build asks" with its
     wait, its options as boxes two to a row, and a one-line typed answer that
     sends on Enter, with no Send answer. A set, a several-pick question and
     every other ask keep the full card, as does every other layout. So does
     a question the agent's own view answered or whose time ran out, whose
     line then says so. */
  const compact = compactHost && layout === 'card' && open && !tabOnly && !movedOn && !elapsed && !ask.secret && !ask.sent_at && ask.kind === 'question'
    && !pageQuestion && ask.questions.length === 1 && !ask.questions[0].multi_select
    && (engine || anton || isAgentQuestion(ask) || hookQuestion);
  const pageId = ask.page_id;
  const openFinding = pageQuestion && pageId && onOpenPage ? () => onOpenPage({
    id: pageId, title: ask.page_title ?? '', projectId: ask.project_id, ...(ask.line != null && { line: ask.line }),
  }) : null;
  /* An opening's preview names no title until the snapshot read brings it,
     so its source line leaves the title out; a page with an empty title reads as untitled. */
  const pageTitle = ask.page_title == null ? null : ask.page_title || t('asks.pageQuestion.untitled');
  const sourceLine = () => pageTitle === null
    ? t(agent ? 'asks.pageQuestion.sourceNoTitle' : 'asks.pageQuestion.sourceNoTitleNoAgent', { agent })
    : t(agent ? 'asks.pageQuestion.source' : 'asks.pageQuestion.sourceNoAgent', { title: pageTitle, agent });
  const sentAnswer = ask.answer_text?.trim();
  const answeredLine = !sentAnswer ? t('asks.pageQuestion.writtenBack') : ENDS_SENTENCE.test(sentAnswer)
    ? t('asks.pageQuestion.answeredSentence', { answer: sentAnswer })
    : t('asks.pageQuestion.answered', { answer: quotedAnswer(sentAnswer) });
  /* While a page question's answer or a ticket sends, its field keeps the
     focus and its text, and takes no edits. */
  const fieldSending = busy || Boolean(ask.submitting);
  /* A page question takes free text alone, sent as the reply to its one question. */
  function sendPageAnswer() {
    const text = pageAnswer.trim();
    if (text) void send({ answers: [{ index: 0, values: [], text }] });
  }

  const proposal = agentProposal(ask);
  const proposalShown = proposal !== null && !tabOnly && !ask.secret && !history;
  const startAsk = route ?? ask;
  const autoHold = proposalShown && startAsk.state === 'open' && startAsk.auto_start_hold && startAsk.proposal?.work_kind
    ? <AutoStartHoldLine reason={startAsk.auto_start_hold} agent={startAsk.proposal.flow_agent} kind={startAsk.proposal.work_kind}
        projectId={startAsk.auto_start_hold_personal_row ? null : startAsk.project_id} /> : null;
  /* The kind-specific hold already explains an own-login reopen. Other
     launch failures keep their refusal, including an Anton suggestion
     over a kind row that still uses MindsHub. A queued Start came after
     that failure and says what it waits on itself. */
  /* A Send back's redo that an extra folder stopped says so in its own red
     card beside the note (SentBackCards). */
  const launchNote = open && ask.kind === 'next_agent' && !ask.queued_start && isOneOf(ASK_REOPEN_REASONS, ask.launch_failure_reason)
    && !(autoHold && ask.launch_failure_reason === 'own_login_changed') && !folderStoppedRedo(ask)
    ? <LaunchRefusalNote agent={kind} harness={ask.proposal?.harness} projectId={ask.project_id}
      refusal={{ code: 'launch_failed', reason: ask.launch_failure_reason }} /> : null;
  /* Edit the note opens the redo's start line: the card's own box, or on a
     row, the box in its Details' Before tab. */
  function editNote() {
    if (!row) {
      setNoteFocus(true);
      return;
    }
    setDetailsTab('checks');
    setDetailsFocus('startLine');
    setDetailsOpen(true);
  }
  useEffect(() => {
    if (!noteFocus) return;
    const box = cardElement.current?.querySelector<HTMLTextAreaElement>('.factory-handoff__line textarea');
    if (!box) return;
    box.focus();
    setNoteFocus(false);
  }, [noteFocus]);
  const sentBackCards = proposal && open && ask.handoff?.kind === 'next'
    ? <SentBackCards ask={ask} agent={proposal.proposal.flow_agent} onEditNote={editNote} /> : null;
  const handoff = ask.handoff;
  /* The note the user sent the work back with, when there is one. */
  const sentBackNote = handoff?.note?.trim();
  const next = handoff?.kind === 'next' ? ask.proposal : null;
  /* "Plan suggests these picks", beside "Start Build?" on the same
     baseline, while the hand-off's proposal names the agent that suggested
     its picks (its `suggested_by`). */
  const suggestion = proposalShown && next?.suggestion;
  const suggester = suggestion ? <span className="factory-ask__suggester">
    {t('handoff.suggests', { agent: t('writers.' + suggestion.by, { ns: 'factoryLibrary' }) })}</span> : null;
  const openedSeq = ask.opened_seq;
  /* The stages Stop here skips, on a sign-off whose `then` the sidecar sent,
     while the window can close its work item (stopHereSkips); none where
     it offers no Stop here. */
  const stopHereSkipped = signOffThen && handoff?.kind === 'sign_off' && ask.work_item_id && ask.session_id && closeWorkItem
    ? stopHereSkips(workKind, handoff.flow_agent) : [];
  /* Stop here answers the sign-off `stop_here`, whatever its `then` names:
     the sidecar signs the agent off, saves Plan's draft as the User story's
     next version as a Sign off does, and opens no next agent, so nothing can
     start one. The card then asks at once for the close the sidecar offers
     at that hand-off, the work item's `close_handoff` for the signed-off
     agent and the stage after it (the first that Stop here skips). The
     close's checks pass over this ask and its stage's agents, which Stop
     here's confirm already covers, and show for anything else
     (stopHereConfirmed). A close that doesn't begin leaves an error row in
     the lists of the work item's and the agent's asks (keepStopHereFailure),
     and so does an answer that failed on its way (send). */
  async function stopHere() {
    setStopping(false);
    const { work_item_id: workItemId, session_id: sessionId } = ask;
    const next = stopHereSkipped.at(0);
    if (!workItemId || !sessionId || handoff?.kind !== 'sign_off' || !hasOpeningSequence(openedSeq) || !next) return;
    if (!await send({ decision: 'stop_here', opened_seq: openedSeq }, 'stop_here')) return;
    const began = closeWorkItem?.([workItemId], { session_id: sessionId, sign_off_seq: openedSeq, next_agent: next, handoff_seq: null },
      stopHereConfirmed(inboxSnapshot, ask.ask_id, workItemId, handoff.flow_agent, sessionId)) ?? false;
    if (!began) keepStopHereFailure('close');
  }
  const stopHereConfirm = stopping && open && handoff?.kind === 'sign_off' && stopHereSkipped.length > 0
    ? <StopHereDialog flowAgent={handoff.flow_agent} skips={stopHereSkipped} replacesEdit={signOffThen?.replaces_edit !== undefined} onConfirm={() => void stopHere()} onCancel={() => setStopping(false)} /> : null;
  /* The next stage's picks pill, joined to the primary where Sign off starts the next agent. */
  /* The sidecar lays a sign-off's kept suggestion over the opening to make
     `then.next_pick` (handoffs.sign_off_then), so with a suggestion kept that
     pick is the suggestion in full, as a next-agent proposal's recommended_*
     fields hold it. `handoff.suggested` itself names only the fields the
     agent named, and a field it left out must still match for the tag. */
  const signedOffSuggestion = handoff?.kind === 'sign_off' && handoff.suggested && nextPick && preview
    ? { by: handoff.flow_agent, pick: { ...preview, model: resolveClaudeAlias(preview, { models, modelMeta }, nextPick.model).model } }
    : null;
  const nextPicks = nextAgent && !tabOnly && !ask.secret ? <NextPicksPill agent={nextAgent} pick={shownNextPick} suggestion={signedOffSuggestion}
    onPick={pick => chooseNextPick(ask, shownNextPick ? keepClaudeAlias(selectedNextPick, shownNextPick, pick) : pick)}
    disabled={!canAnswer} models={models} modelMeta={modelMeta}
    before={nextChecks && shownNextPick && <SignOffBefore ask={ask} nextAgent={nextAgent} agent={t('writers.' + nextAgent, { ns: 'factoryLibrary' })}
      pick={shownNextPick} checks={nextChecks} startChecks={nextStart.shown.checks} workKind={workKind} workItemMode={workItemMode} />} /> : null;
  /* Under the buttons wherever they draw, once per place: the row or the
     card, and Details over it, whose button points at its own copy. */
  const nextNotes = (id: string) => nextChecks && nextAgent
    ? <NextAgentNotes id={id} checks={nextStart} agent={t('writers.' + nextAgent, { ns: 'factoryLibrary' })} projectId={ask.project_id} /> : null;
  const nextNotesId = nextStart.warned ? nextStartId : undefined;
  const detailsNotesId = nextNotesId && nextNotesId + '-details';
  const actions: ActionBarProps = {};
  /* A sign-off's buttons where `then` names what they lead to, which the
     card, its row and its Details draw in the hand-off's order
     (HandOffActions). `actions` still holds them for the keys and the rest.
     Render tests `handOffShown`, never the actions, whose handlers read refs. */
  let handOff: HandOff | null = null;
  let handOffShown = false;
  /* A Send back's words, by the stage that `then` says it runs again. */
  const sendBackTo = signOffThen?.send_back_to && handoff ? sendBackWords(t, handoff.flow_agent, signOffThen.send_back_to) : null;
  /* What a Send back returns, which its popover shows over the note. Open
     report opens the work item's findings page where the agent wrote its
     report there. No page holds Plan's draft until the user signs it off, so
     Plan's opens Details, which shows the whole draft, and so does any other
     where this window opens no page. */
  const reportPageId = handoff?.report_written && handoff.flow_agent !== 'start_work' ? snapshotItem?.findings_page_id : null;
  const sendBackReport: SendBackReport | null = sendBackTo && handoff && ask.summary.trim() ? {
    heading: t(handoff.flow_agent === 'start_work' ? 'handoff.sendBackTo.draft' : 'handoff.sendBackTo.report',
      { agent: t('writers.' + handoff.flow_agent, { ns: 'factoryLibrary' }) }),
    at: ask.opened_at,
    text: ask.summary,
    onOpen: () => {
      if (reportPageId && onOpenPage) {
        onOpenPage({ id: reportPageId, projectId: ask.project_id, ...(ask.work_item_id && { workItemId: ask.work_item_id }) });
        return;
      }
      setDetailsTab('text');
      setDetailsFocus(null);
      setDetailsOpen(true);
    },
  } : null;
  /* Whether the secondary action sends a sign-off back, or a Codex tab
     writer's plan with Keep planning, so the note box shows. */
  let sendsBack = false;
  /* Whether that note goes with Keep planning, which labels it. */
  let keepsPlanning = false;
  /* Whether the permission takes a Deny with a note, so the note box shows. */
  let deniesWithNote = false;
  /* The permission's plain Deny and Deny with a note, which its row shows
     whether or not the note is open in Details. */
  let rowDeny: AskButtonsProps['actions'] = {};
  /* Every launch failure but go_check_unanswered comes after the go check
     wrote the go, and a first agent's go moves its work item to In progress.
     go_check_unanswered may come before it, so desktop main can't tell. */
  const failedAfterGo = Boolean(ask.launch_failure_reason) && ask.launch_failure_reason !== 'go_check_unanswered';
  if (open && proposalShown && coordinatorProposal && hasOpeningSequence(openedSeq)
    && !(proposal.startable && failedAfterGo && !startRefused)) {
    /* Not now closes a coordinator's proposal and launches nothing, for a
       first agent and a later one alike. Cowork's own proposal, such as the
       Start box's reopened card, has no Not now: the sidecar refuses it there,
       since nothing else would start that work item's agent again. A
       hand-off's Not now holds its work instead, below. Nor does a first
       agent's card that reopened after its go started the work item: the
       sidecar refuses Not now there too, and only Start goes on. Once the
       sidecar refuses that Start as well, the item has left In progress, and
       Not now closes the card again. */
    actions.secondary = { label: t('asks.notNow'), disabled: !canAnswer,
      onClick: () => void send({ decision: 'not_now', opened_seq: openedSeq, memory_level: memoryLevel }) };
  } else if (open && !tabOnly && !ask.secret && ask.kind === 'skill_stop' && hasOpeningSequence(openedSeq)) {
    actions.primary = {
      label: t('agent.continue.button'), shortcut: 'Meta+Enter', disabled: !canAnswer,
      onClick: () => void send({ decision: 'continue_step', opened_seq: openedSeq }),
    };
  } else if (open && !tabOnly && !ask.secret && ask.kind === 'permission') {
    /* ⌘↵ is always Allow once. A plain Deny stops a Claude Code agent, as
       its Terminal's No does, and Deny with a note, in the ⋯ menu, lets it
       go on with the note. With the note open, the button that sends it
       takes Deny's place, and Deny goes in the menu. The lasting choices are in the card's body (PermissionChoices).
       The engine takes no note. */
    const describedBy = queued ? queuedLineId : outsideSandbox ? sandboxLineId : undefined;
    actions.primary = {
      label: t('asks.allow'), shortcut: 'Meta+Enter', disabled: !canAnswer, describedBy,
      onClick: () => void send({ decision: 'allow_once' }),
    };
    const deny = { label: t('asks.deny'), outlined: true, disabled: !canAnswer, offReason, describedBy,
      onClick: () => void send({ decision: 'deny' }) } satisfies ActionSpec;
    actions.secondary = deny;
    if (!engine) {
      deniesWithNote = true;
      /* The note's box is the card's, so a row's Deny with a note opens Details. */
      const denyWithNote = { label: t('asks.permission.denyWithNote'), disabled: !canAnswer, offReason, onClick: () => {
        setEditingNote(true);
        if (row) openNote();
      } } satisfies ActionSpec;
      rowDeny = { secondary: deny, overflow: [denyWithNote] };
      actions.overflow = [denyWithNote];
      if (editingNote) {
        actions.secondary = { label: t('asks.permission.sendNote'), outlined: true, disabled: !canAnswer || !note.trim() || noteTooLong,
          onClick: () => void send({ decision: 'deny', note }) };
        actions.overflow = [deny];
      }
    }
  } else if (open && !tabOnly && !ask.secret && linear) {
    const describedBy = queued ? queuedLineId : undefined;
    actions.primary = {
      label: <><span className="min-w-0 truncate">{t('asks.linear.action.' + linear.kind)}</span><kbd aria-hidden="true" className="factory-ask__key">{shortcutHint(answerShortcut)}</kbd></>,
      shortcut: answerShortcut, disabled: !canAnswer || ticketHeld, describedBy: describedBy ?? (storyEmpty ? storyEmptyId : undefined),
      onClick: () => void send(linear.kind === 'ticket' && ticket ? { decision: 'allow_once', title: ticket.title, description: ticket.description,
        ...(linear.story_version !== undefined && { story_version: linear.story_version }) } : { decision: 'allow_once' })
        .then(taken => { if (taken && linear.kind === 'ticket') dropOlderTicketDrafts(ask); }),
    };
    actions.secondary = { label: t('asks.notNow'), outlined: true, disabled: !canAnswer, describedBy, onClick: () => void send({ decision: 'deny' }) };
    /* One item in the ⋯ menu opens the edit and goes back to the card's
       title and the User story's text. The edit's fields are the card's, so a
       row's opens Details. */
    if (ticket) {
      actions.overflow = [editedTicket
        ? { label: t('asks.linear.storyText'), disabled: !canAnswer, offReason, onClick: () => setTicketEdit(undefined) }
        : { label: t('asks.linear.edit'), disabled: !canAnswer, offReason, onClick: () => {
          focusTicketEdit.current = true;
          editTicket(ticket);
          if (row) {
            setDetailsFocus('ticket');
            setDetailsOpen(true);
          }
        } }];
    }
  } else if (open && !tabOnly && !ask.secret && draftPr) {
    /* A draft PR ask takes Allow once or Deny alone, with no rule and no
       note (ReachesPeopleAnswer in cowork-server's cowork/factory/ask_answers.py).
       Allow once shows its ⌘↵ beside its label, and Deny is bordered, as
       the D-DraftPR board draws them. */
    const describedBy = queued ? queuedLineId : undefined;
    actions.primary = {
      label: <><span className="min-w-0 truncate">{t('asks.allow')}</span><kbd aria-hidden="true" className="factory-ask__key">⌘↵</kbd></>,
      shortcut: 'Meta+Enter', disabled: !canAnswer, describedBy, onClick: () => void send({ decision: 'allow_once' }),
    };
    actions.secondary = { label: t('asks.deny'), outlined: true, disabled: !canAnswer, describedBy, onClick: () => void send({ decision: 'deny' }) };
  } else if (open && !tabOnly && !ask.secret && repositoryAdd) {
    /* Deny, then Allow, as WI-AddRepo-Ask draws them. Allow adds the
       repository to the work item for good and gives the agent a folder
       there, so it reads "Allow", not "Allow once". Neither carries a rule
       or a note. */
    const describedBy = queued ? queuedLineId : undefined;
    actions.primary = { label: t('asks.repositoryAdd.allow'), disabled: !canAnswer, describedBy, onClick: () => void send({ decision: 'allow_once' }) };
    actions.secondary = { label: t('asks.deny'), outlined: true, disabled: !canAnswer, describedBy, onClick: () => void send({ decision: 'deny' }) };
  } else if (open && !tabOnly && !ask.secret && pageQuestion) {
    actions.primary = { label: t('asks.pageQuestion.answer'), shortcut: answerShortcut, disabled: !canAnswer || !pageAnswer.trim(),
      onClick: sendPageAnswer };
  } else if (planLive && planWords) {
    /* The full card shows the chord beside Approve plan. A row's button
       shows it itself (AskRow's RowButton), and the folded line shows none. */
    const approveLabel = row || folded ? planWords.approve
      : <><span className="min-w-0 truncate">{planWords.approve}</span><kbd aria-hidden="true" className="factory-ask__key">{shortcutHint(answerShortcut)}</kbd></>;
    actions.primary = { label: approveLabel, shortcut: answerShortcut, disabled: planAnswerOff,
      describedBy: queued ? queuedLineId : undefined, onClick: () => void send(planAnswer('plan_accepted')) };
    const asker = ask.session_id;
    actions.secondary = { label: t('asks.plan.keepPlanning'), outlined: true, disabled: planAnswerOff,
      describedBy: queued ? queuedLineId : undefined, onClick: () => void send(planAnswer('send_back')) };
    if (!inAgentView && asker) {
      actions.overflow = [{ label: t('asks.openAgent'), onClick: () => onOpenAgent(asker, ask.project_id) }];
    }
  } else if (open && !tabOnly && !ask.secret && ask.kind === 'question') {
    /* A compact question sends on a pick or on Enter in its typed answer. */
    if (!compact) actions.primary = { label: t('asks.sendAnswer'), shortcut: answerShortcut, disabled: !complete || !canAnswer,
      onClick: () => void send({ answers: ask.questions.map((_, index) => replyAt(index)) }) };
    /* More time sits beside the answer while Anton still waits, bordered as
       D-Expiry draws it. */
    if (anton && ask.expires_at) {
      actions.secondary = { label: t('asks.anton.moreTime'), outlined: true, disabled: !canAnswer, onClick: () => void send({ more_time: true }) };
    }
  }

  if (open && openFinding) actions.secondary = { label: t('asks.pageQuestion.openFinding'), onClick: openFinding };

  if (open && handoff && !tabOnly && !ask.secret && openedSeq) {
    if (handoff.kind === 'next' && !proposal) {
      actions.secondary = { label: t('handoff.notNow'), disabled: !canAnswer,
        onClick: () => void send({ decision: 'not_now', opened_seq: openedSeq, memory_level: memoryLevel }) };
    } else if (approvablePlan(ask, handoff)) {
      actions.primary = { label: approvePlanLabel(t, handoff.flow_agent, agentRow?.step), shortcut: 'Meta+Enter', disabled: !canAnswer,
        onClick: () => void send({ decision: 'approve_review_edits', opened_seq: openedSeq }) };
      /* A Codex tab writer's plan also takes Keep planning, with the note its
         revised plan follows. The note stays in the plan's record, and Cowork
         types a fixed line that tells the agent to read it (`plan_line` in
         cowork-server). */
      if (ask.harness === 'codex_tab') {
        sendsBack = true;
        keepsPlanning = true;
        actions.secondary = { label: t('asks.plan.keepPlanning'), disabled: !canAnswer || (editingNote && (!note.trim() || noteTooLong)),
          onClick: () => editingNote ? void send({ decision: 'send_back', opened_seq: openedSeq, note }) : setEditingNote(true) };
      }
    } else if (handoff.kind === 'ended') {
      const rerun = () => void send({ decision: 'rerun', opened_seq: openedSeq, memory_level: memoryLevel });
      if (ask.proposal) {
        actions.primary = { label: t('startBox.start'), shortcut: 'Meta+Enter', disabled: !canAnswer,
          onClick: () => void send({ decision: 'start', opened_seq: openedSeq, memory_level: memoryLevel }) };
        actions.secondary = { label: t('handoff.rerun'), disabled: !canAnswer, onClick: rerun };
      } else if (inLine) {
        /* At the end of the stage line, as WI-Linear-a5-Rerun draws it, Run
           again is the stage's one action, and ⌘↵ presses it. */
        actions.primary = { label: t('handoff.rerun'), shortcut: 'Meta+Enter', disabled: !canAnswer, onClick: rerun };
      } else {
        actions.secondary = { label: t('handoff.rerun'), disabled: !canAnswer, onClick: rerun };
      }
    } else if (handoff.kind === 'sign_off') {
      const draftMissing = handoff.flow_agent === 'start_work' && !ask.summary.trim();
      /* The primary names what Sign off leads to, such as Start build, and
         one click signs off and starts it (signOff). With a warning under
         it, the click starts that agent past it, as a Start card's does. */
      const primary: ActionSpec = { label: nextStart.warned ? t('launch.startAnyway') : signOffLabel(t, handoff.flow_agent, signOffThen), tooltip: signOffTooltip(t, handoff.flow_agent, signOffThen),
        shortcut: 'Meta+Enter', disabled: !canAnswer || draftMissing || nextChecks?.hold === true,
        onClick: () => void signOff({ decision: 'sign_off', opened_seq: openedSeq }) };
      actions.primary = primary;
      /* Send back shows where `then` names the stage it runs again, and is
         named for that stage, such as Send back to Plan. Without `then`, Plan
         and the agents that write code take it, as Send back. On the card and
         in Details, one button opens the note box and then sends the note, so
         its words change as the box opens. */
      sendsBack = signOffThen ? signOffThen.send_back_to !== null : handoff.flow_agent === 'start_work' || writesCode(handoff.flow_agent);
      const sendNote = () => void send({ decision: 'send_back', opened_seq: openedSeq, note });
      const sendBack = sendsBack ? {
        label: editingNote ? sendBackTo?.send ?? t('handoff.rerun') : sendBackTo?.open ?? t('handoff.sendBack'),
        disabled: !canAnswer || (editingNote && (!note.trim() || noteTooLong)),
        offReason: offReason ?? (editingNote ? t(noteTooLong ? 'handoff.noteLimit' : 'handoff.noteFirst') : undefined),
        onClick: () => editingNote ? sendNote() : setEditingNote(true) } satisfies ActionSpec : null;
      /* Stop here takes Plan's draft as Sign off does, so a draft that
         is missing holds both. */
      const stopHereAction = stopHereSkipped.length > 0
        ? { label: t('handoff.stopHere.action'), disabled: !canAnswer || draftMissing,
          offReason: offReason ?? (draftMissing ? t('handoff.noReport') : undefined), onClick: () => setStopping(true) } satisfies ActionSpec : null;
      actions.secondary = sendBack;
      actions.overflow = [stopHereAction];
      /* The row's and the line's Send back sends the note from its popover. */
      handOff = { sendBack: sendBack && sendBackTo && { ...sendBack, tooltip: sendBackTo.keeps },
        note: sendBackTo && { canAnswer, words: sendBackTo, report: sendBackReport, note, onNote: setNote, tooLong: noteTooLong, onSend: sendNote },
        picks: nextPicks, primary };
      handOffShown = signOffThen !== null;
    }
  }

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const card = cardElement.current;
    /* Enter alone on the button that writes to Linear does nothing. */
    if (linear && event.key === 'Enter' && !answerChord(event, mac) && event.target instanceof HTMLElement
      && event.target.closest(`button[aria-keyshortcuts="${answerShortcut}"]`)) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      /* In Details, Esc closes the popup (Modal). A plan's line is the plan
         folded: Escape there has nothing to close. A draft PR card and a
         Linear card never fold: what they would publish always shows. In
         the stage row's popover, Esc closes the popover. A compact card
         has no line to fold into. */
      if (row || planLine || draftPr || linear || chatDraft || inPopover || compact) return;
      event.preventDefault();
      event.stopPropagation();
      setFolded(true);
      if (planLive) focusPlanCard.current = true;
      else summaryButton.current?.focus();
    } else if (event.key === 'Enter' && (chordAnywhere ? answerChord(event, mac) : event.metaKey && !event.ctrlKey)
      && !event.altKey && !event.shiftKey && !event.repeat && canAnswer) {
      /* The chord on the focused primary presses it here: Chromium on macOS
         sends no keypress for a Cmd chord, so the button gets no click of its
         own, and preventDefault keeps any other browser from adding one. */
      const onPrimary = event.target instanceof HTMLButtonElement && card?.contains(event.target)
        && event.target.getAttribute('aria-keyshortcuts') === actions.primary?.shortcut;
      if (actions.primary?.shortcut && !actions.primary.disabled
        && (ask.kind === 'permission' || chordAnywhere || draftPr || event.target === card || onPrimary)) {
        event.preventDefault();
        event.stopPropagation();
        actions.primary?.onClick?.();
      } else if (proposal && !folded && card && event.target === card) {
        // A focuses the article. Use the composer's existing Start control
        // so its readiness, preflight, and in-flight checks also own the chord.
        const start = card.querySelector<HTMLButtonElement>('button[data-factory-start]');
        if (start && !start.disabled) {
          event.preventDefault();
          event.stopPropagation();
          start.click();
        }
      }
    }
  }

  const refusalNote = refused && status !== 'open' && status !== 'sent' ? t('asks.states.' + status) : '';

  /* Why the hand-off's last start ended without its agent. Auto's hold on an
     own sign-in says that itself, and so does the red card of a redo that an
     extra folder stopped. A settings file that reads again no longer stops
     the agent, so the row drops it as the card does. */
  const lastEnd = row && proposal && !(autoHold && ask.launch_failure_reason === 'own_login_changed') && !folderStoppedRedo(ask)
    ? startEndOf(ask, startRecord) : null;
  const startEnd = startState?.settingsFixed && endReadsSettings(lastEnd) ? null : lastEnd;
  /* A Send back's redo keeps its own words, and only says why under them. */
  const endedStart = startEnd && !handoff?.sent_back && startEndFailed(startEnd) ? startEnd : null;
  const startedAgent = proposal ? t('writers.' + proposal.proposal.flow_agent, { ns: 'factoryLibrary' }) : kind;
  /* Whose need the ask is: the agent that didn't start, once its start ended,
     as the stage row names it, or whose queue needs them. */
  const needer = (startEnd && !handoff?.sent_back && !startEndWaits(startEnd)) || ask.queued_start ? startedAgent : agent;
  /* Cancel on the Start that waits for its folder. */
  const queuedCancel = useCancelQueuedStart(ask, startedAgent);
  /* The live region gets its words from here, not from state, so an
     announcement never re-renders the card. Its words follow the agent the
     ask waits on, which a start that ended after the opening changes. A
     refusal's note shows in place of the announcement. */
  useEffect(() => {
    if (!open || !announce) {
      announced.current = null;
    } else if (waitsInQueue(ask)) {
      announced.current = null;
      unclaimAnnouncement(ask);
    } else {
      /* Once More time moves the deadline, the minute warning no longer
         holds: each copy clears its own, whichever copy gave it. */
      if (minuteAhead && announced.current === 'minute') announced.current = null;
      /* A row announces its ask; its card's body waits hidden until Details opens. */
      const shown = row ? rowElement.current : cardElement.current;
      if (!shown?.closest('[inert], [hidden], [aria-hidden="true"]')) announced.current = claimAnnouncement(ask, minute) ?? announced.current;
    }
    const announcement = announced.current === null ? '' : announced.current === 'minute' ? t('asks.minute', { ask: label })
      : ask.handoff?.kind === 'final' ? t('notifications.banner.summary', { agent: label, summary })
        : needer ? t('asks.needsYou', { agent: needer }) : t('asks.needsAnswer');
    const region = liveRegion.current;
    const words = refusalNote || announcement;
    if (region && region.textContent !== words) region.textContent = words;
  }, [announce, open, needer, label, minute, minuteAhead, t, ask, summary, refusalNote, row]);
  useLayoutEffect(() => {
    if (!focusPlanCard.current) return;
    focusPlanCard.current = false;
    cardElement.current?.focus();
  });
  /* A row shows an answer that failed to send, or a kept Start's failure, as
     an error, which the list puts first. */
  const failedAnswer = keptError === null && open && !ask.sent_at ? failure : null;
  /* A Start that failed: the kept Start's, else the card's own. Starting
     again on Anton meets Anton's refusal again, so the row names it, as the
     Start box does, where any other failure asks for a Retry. */
  const failedStart = keptError ?? (startEnd === null && startState?.failed ? startState : null);
  /* On the work item page, the stage row says why the start ended. */
  const endSaidAbove = Boolean(stageStart?.end) && stageStart?.ask_id === ask.ask_id;
  const antonEnd = endedStart?.kind === 'refused' && endedStart.refusal.code !== 'launch_failed' && isAntonRefusal(endedStart.refusal) ? endedStart.refusal : null;
  const startError = antonEnd && !endSaidAbove ? antonRefusalLine(antonEnd, t)
    : endedStart ? t('launch.refusals.title', { agent: startedAgent }) : failedStart && (failedStart.antonRefusal ? antonRefusalLine(failedStart.antonRefusal, t) : t('startBox.answerFailed'));
  const errorMessage = (failedAnswer ? failureText(failedAnswer, t) : null) ?? startError;
  const reportError = useEffectEvent((error: boolean) => onErrorChange?.(error));
  const hasError = row && errorMessage !== null;
  /* A row that leaves while it shows an error takes it off the list's errors. */
  useEffect(() => {
    reportError(hasError);
    return () => { if (hasError) reportError(false); };
  }, [hasError]);
  const asker = ask.handoff?.kind === 'final' ? label : agent;
  /* A Codex writer's Plan ask, which the sidecar opened for its plan: its
     line names the agent's harness, and it says the build's effort as text. */
  const codexWriterPlan = sidecarPlanAsk(ask) && (ask.harness === 'codex_engine' || ask.harness === 'codex_tab');
  /* The gray line names who asks and on which work item, a Codex writer's
     plan its harness, then any state but Open. It falls back to the kind when
     the card knows neither. */
  const line = [...([asker, workItem].some(Boolean) ? [asker, workItem] : [kind]),
    codexWriterPlan ? t(ask.harness === 'codex_engine' ? 'harnessMenu.codexMindsHub' : 'harnessMenu.codexOwn') : null,
    status === 'open' ? null : t('asks.states.' + status)].filter(Boolean).join(' · ');
  /* In an Auto work item, an open ask's line ends with its tag: in the card,
     in its one-line plan, and in a row, which shows it beside its buttons
     and again at the end of its Details' subtitle. */
  const startRunning = startRecord?.state.kind === 'running';
  const tag = autoTagKind(ask, workItemMode, startRunning ? keptPick && 'running' : waitsInQueue(ask) ? 'running'
    : keptPick || ask.queued_start || (startRecord && startWaitsOnPerson(startRecord)) ? 'ended' : null);
  const subtitle = tag ? <TaggedLine kind={tag}><span>{line}</span></TaggedLine> : line;
  /* A plan card shows the plan under its question with its line breaks: the
     plan as the agent wrote it, or the summary when the ask carries no plan. */
  const planShown = showsPlan(ask);
  const planText = ask.plan || summary;
  /* A hand-off that only the terminal answers has the summary as its heading,
     or in the box under it. */
  const summaryShown = !ask.plan && (headings.question === summary || headings.handoffText !== null);
  /* A declared stop whose card holds text under its one line reads its
     summary in Details as a hand-off does. */
  const longStop = ask.kind === 'skill_stop' && headings.handoffText !== null;
  const estimate = (open || history) && !ask.secret && (ask.kind === 'plan_review' || anton) && ask.estimate_text
    ? t('asks.plan.estimate', { text: ask.estimate_text }) : undefined;
  const sessionId = ask.session_id;
  const agentQuestion = isAgentQuestion(ask);
  const expiredQuestion = agentQuestion && ask.state === 'expired';
  /* Open Terminal sits beside Allow only on a Claude Code permission, whose
     dialog stays up in its Terminal. While the Inbox holds a Codex tab's ask,
     its Terminal shows only a status line, so the card offers Open Terminal
     once the ask is tab-only. Codex shows its own prompt for a held
     permission as soon as the hold's time is up or the hooks bridge loses the
     sidecar, before the snapshot says tab-only, so such a card offers it too
     once it is elapsed or disconnected. A Codex tab's other asks, such as an
     ask_user question or a sign-off, wait on no prompt in the Terminal. */
  const showTerminal = !terminalBelow && !engine && !anton && sessionId && open && (tabOnly
    || (ask.harness === 'codex_tab' && ask.source === 'hook' && ask.kind === 'permission' && (elapsed || Boolean(ask.disconnected)))
    || (ask.kind === 'permission' && ask.harness === 'claude_code'));
  /* Claude Code's own dialog stays up in the Terminal, and the first answer
     wins. A Codex tab's Terminal takes no answer while the Inbox holds its ask. */
  const answerBelow = terminalBelow && open && !tabOnly && !movedOn && !elapsed
    && ((ask.kind === 'permission' && ask.harness !== 'codex_tab') || hookQuestion || hookPlan);
  /* An engine or Anton ask the Inbox can't answer goes to the agent's Chat in
     Factory: neither agent has a Terminal. So does a Codex · MindsHub agent's
     plan, since its Chat holds the plan turn in full. The agent's own views
     leave the button off. */
  const codexPlan = sidecarPlanAsk(ask) && ask.harness === 'codex_engine';
  const showAgent = !inAgentView && sessionId && open && (((engine || anton) && tabOnly) || codexPlan);
  /* The way to the ask's agent: in the ⋯ menu after its answers, or, on an
     ask that only the agent's own view answers, the button in their place. */
  const link = showTerminal ? { label: t('asks.openTerminal'), outlined: true, onClick: () => onOpenTerminal(sessionId, ask.project_id) } satisfies ActionSpec
    : showAgent ? { label: t('asks.openAgent'), outlined: true, onClick: () => onOpenAgent(sessionId, ask.project_id) } satisfies ActionSpec : null;
  const linkAnswers = link !== null && tabOnly;
  const linkedActions: ActionBarProps = { ...actions, secondary: linkAnswers ? link : actions.secondary, overflow: [actions.overflow, !linkAnswers && link] };
  const expiredAt = (engine || anton) && ask.state === 'expired' ? ask.closed_at ?? ask.expires_at : null;
  const cardIdentity = {
    'data-factory-ask': ask.ask_id, 'data-factory-opening': askProjectionKey(ask), 'data-factory-epoch': ask.storeEpoch,
    'data-factory-project': ask.project_id, 'data-factory-ask-state': ask.state,
  };
  /* The whole summary or question, from the Details under a box that cuts
     it (SummaryBox) or on an expired question's line, to read: the card keeps
     its answers. It sits outside the card's wrapper, so Escape in it closes it
     and never folds the card. It holds nothing to keep, so it renders only
     while open. */
  const wholeText = detailsOpen && <AskDetails open onClose={() => setDetailsOpen(false)} title={headings.next ?? label} subtitle={line} content={detailsContent}>
    <article className="factory-ask factory-ask--details" tabIndex={-1}>
      <div className="factory-ask-details__panel">
        {headings.questionText ? <DetailsQuestion headings={headings} />
          : <div className="factory-ask-details__text"><AskText text={summary} headingShift={1} /></div>}
      </div>
    </article>
  </AskDetails>;
  /* An expired MCP question, an engine ask its engine's own record expired,
     and an Anton ask Anton stopped waiting on, close to one line with the
     agent to open. Anton's line says when its wait ran out and what Anton did.
     A question of more than one line keeps its Details, since a coordinator's
     page has no History to read it in. */
  if (!history && (expiredQuestion || expiredAt)) {
    const command = expiredAt && ask.kind === 'permission' ? ask.grant?.command : null;
    const [before, after = ''] = command ? t('asks.engineAskedToRun', { command: COMMAND_SLOT }).split(COMMAND_SLOT) : [];
    const [commandLine, moreLines] = command ? commandFirstLine(command) : ['', false];
    const questionId = radioGroupId + '-summary';
    return <>
      <article {...cardIdentity} ref={cardElement} tabIndex={-1} aria-label={[label, workItem].filter(Boolean).join(' · ')}
        className="factory-ask factory-ask--expired">
        <div className="min-w-0">
          <h3 id={questionId} className="code-decision-tray__question">{command
            ? <>{before}<code>{commandLine}</code>{moreLines && ' …'}{after}</>
            : antonHeading ?? (asked ? shortLine(asked) : kind)}</h3>
          <div className="factory-ask__expired-line">
            {expiredAt
              ? <PastTime at={expiredAt}
                words={time => t(antonLines?.expired ?? (ask.kind === 'permission' ? 'asks.engineDenied' : 'asks.expiredAt'), { time })} />
              : ask.expires_at
                ? <PastTime at={ask.expires_at} words={time => t('asks.expiredAt', { time })} />
                : <span>{t('asks.states.expired')}</span>}
            {headings.questionText && <DetailsLink questionId={questionId} onDetails={() => setDetailsOpen(true)} />}
          </div>
        </div>
        {sessionId && <Button size="sm" onClick={() => onOpenAgent(sessionId, ask.project_id)}>{t('asks.openAgent')}</Button>}
      </article>
      {headings.questionText && wholeText}
    </>;
  }
  /* Only a writer's go starts a build, so only its plan says the build's
     effort: as the Effort and Ultracode rows where the plan carries
     plan_picks, else as one line, as a Codex writer's open plan does. */
  const effort = buildsAfterPlan(agentRow) && agentRow?.pick?.effort ? effortLabel(agentRow.pick.effort) : null;
  const effortLine = !effort ? null : planLive && !planRows ? <p className="factory-ask__effort">{t('asks.plan.effort', { effort })}</p>
    : codexWriterPlan && open ? <p className="factory-ask__effort factory-ask__effort--read-only">{t('asks.plan.effort', { effort })}</p> : null;
  /* The agent a note that didn't type names, by its kind where the row is known. */
  const noteAgent = agentRow ? agentTitle(t, agentRow) : agent ?? ask.agent_name ?? '';
  /* Where Approve plan would restart the agent at other picks, the line and
     the row, which show no rows, say so before the click. */
  const restartLine = planPicks && planRows ? planRestartLine(t, noteAgent, planPicks, planRows) : null;
  const pendingRestart = planPicks && planRows ? planRestart(planPicks, planRows) : undefined;
  /* A failed Approve plan leaves the plan live, its input in the field and
     the failure under it, so its note shows once the plan stops waiting. */
  const untypedShown = ask.untypedNote && !(planLive && ask.untypedNote.outcome.kind === 'answer_failed') ? ask.untypedNote : null;
  const untypedAlert = untypedShown ? <UntypedNoteAlert untyped={untypedShown} agent={noteAgent} /> : null;
  /* The line and the row send the plan's input with Approve plan while the
     input itself is out of view, so they say an input waits, or why Approve
     plan is off once the input runs past its bound. */
  const planStateText = planNoteTooLong ? t('handoff.noteLimit') : [
    pendingRestart && t('asks.plan.restartNote', { agent: noteAgent, effort: effortLabel(pendingRestart.effort),
      ultracode: pendingRestart.ultracode ? 'on' : 'off' }),
    planNote.text && t('asks.plan.withInput')].filter(Boolean).join(' · ');
  const planInputState = planLive && planStateText
    ? <span className="factory-ask__plan-input-state" data-over={planNoteTooLong || undefined} title={restartLine ?? undefined}>
      {planStateText}</span> : null;
  /* A Claude Code agent's plan as one line: what is ready, the plan's first
     line and the wait, with Open the plan and Approve plan. */
  if (planLine && planWords) {
    const openPlan = () => {
      focusPlanCard.current = true;
      setFolded(false);
    };
    const firstLine = planFirstLine(ask.plan ?? '');
    return <div role="presentation" className="contents" onKeyDown={keyDown}>
      <article {...cardIdentity} ref={cardElement} tabIndex={-1} aria-label={[planWords.ready, workItem].filter(Boolean).join(' · ')}
        className="factory-ask factory-ask--plan-line">
        <div ref={liveRegion} role="status" aria-live="polite" className="sr-only" />
        <div className="factory-ask__plan-line">
          <TaggedLine kind={tag}><b>{planWords.ready}</b></TaggedLine>
          <span>{firstLine && <>{firstLine}{' · '}</>}<PlanLineWait openedAt={ask.opened_at} /></span>
          {estimate && <span>{estimate}</span>}
          {status !== 'open' && <span>{t('asks.states.' + status)}</span>}
          {queued ? (onShowEarlierAsk
            ? <Button variant="link" id={queuedLineId} onClick={onShowEarlierAsk}>{earlierAskFirst}</Button>
            : <span id={queuedLineId}>{earlierAskFirst}</span>) : planInputState}
          {untypedAlert}
          {failure && <p role="alert">{failureText(failure, t)}</p>}
        </div>
        <ActionBar className="factory-ask__plan-actions" menuSide="top"
          secondary={{ label: t('asks.plan.openPlan'), outlined: true, onClick: openPlan }} primary={actions.primary} />
      </article>
      <AskRowRefusal ask={ask} />
    </div>;
  }
  /* An answered page question folds into one line. */
  if (!history && pageQuestion && ask.state === 'answered') {
    return <article {...cardIdentity} ref={cardElement} tabIndex={-1} aria-label={[label, workItem].filter(Boolean).join(' · ')}
      className="factory-ask factory-ask--answered-line">
      <p className="min-w-0"><span className="factory-ask__answered">{t('asks.states.answered')}</span>{' · '}
        <strong>{shortLine(summary)}</strong>{' '}{answeredLine}{' · '}
        <span className="factory-ask__finding-source">{sourceLine()}</span></p>
    </article>;
  }
  /* An answered next-agent ask whose go started its agent folds into one
     line that names the agent and the harness it started on. */
  const started = history ? null : startedGo(recovery);
  if (started) {
    const startedAgent = t('writers.' + started.flow_agent, { ns: 'factoryLibrary' });
    return <article {...cardIdentity} ref={cardElement} tabIndex={-1} aria-label={[label, workItem].filter(Boolean).join(' · ')}
      className="factory-ask factory-ask--answered-line">
      <p className="min-w-0"><span className="factory-ask__answered">{t('asks.states.answered')}</span>{' · '}
        <strong>{next ? t('handoff.startNext', { agent: startedAgent }) : summary}</strong>{' '}
        {t('handoff.startedOn', { agent: startedAgent, harness: t('harnessMenu.' + startHarnessPath(started.pick)) })}</p>
      <Button variant="link" className="shrink-0"
        onClick={() => onOpenAgent(started.session_id, ask.project_id)}>{t('handoff.openStarted', { agent: startedAgent })}</Button>
    </article>;
  }
  /* Plan writes the draft the sign-off shows, so a sign-off that carries one has no missing report to note. */
  const startDraftShown = handoff?.kind === 'sign_off' && handoff.flow_agent === 'start_work' && Boolean(ask.summary.trim());
  const noReport = handoff && handoff.kind !== 'plan' && !handoff.report_written && !startDraftShown ? <p>{t('handoff.noReport')}</p> : null;
  const planParts = planShown && ask.parts?.length ? <ol className="list-decimal pl-5">{ask.parts.map((part, index) => <li key={index}>
    <strong>{part.label}</strong><p>{part.behavior}</p>
    <p>{part.low_hours === part.high_hours ? t('handoff.estimateOne', { hours: part.low_hours })
      : t('handoff.estimate', { low: part.low_hours, high: part.high_hours })}{part.effort && ' · ' + part.effort}</p>
    {part.repository_ids.length > 0 && <p>{part.repository_ids.join(', ')}</p>}
  </li>)}</ol> : null;
  const notNow = next && openedSeq && open ? () => void send({ decision: 'not_now', opened_seq: openedSeq, memory_level: memoryLevel }) : undefined;
  const startReady = canAnswer && (!route || answerableNow(route));
  const startWaits = offReason ?? (startReady ? undefined : route?.queue_blocked ? earlierAskFirst : t('actionBusy'));
  /* Under the sign-off's buttons on the card, its row, the stage line and
     Details, while the signed plan would replace a version of the User story
     made since Plan started. */
  const replacesEdit = handOffShown && signOffThen?.replaces_edit !== undefined ? <ReplacesEditLine /> : null;
  const ticketBehind = ticket && editedTicket?.behind ? <TicketBehindNotice disabled={!canAnswer}
    onKeep={() => setTicketEdit({ title: editedTicket.title, description: editedTicket.description, from: storyText })}
    onTakeStory={() => setTicketEdit(undefined)} /> : null;
  /* What the card holds under its headings. In a row's Details, the
     hand-off or plan text and the next agent's Start take their own places. */
  const restContent = <>
            {linear && (linear.kind === 'ticket' && editedTicket
              ? <LinearTicketForm write={linear} draft={editedTicket} edit={editTicket} disabled={!canAnswer && !fieldSending} sending={fieldSending}
                titleTooLong={titleTooLong} descriptionTooLong={descriptionTooLong} />
              : <LinearWritePreview write={linear} label={linearHeading} workItem={workItem} />)}
            {ticketBehind}
            {storyEmpty && <p id={storyEmptyId} className="factory-ask__quiet">{editedTicket ? t('asks.linear.storyEmpty')
              : t('asks.linear.storyEmptyEditClosed', { edit: t('asks.linear.edit'), menu: t('ui.actionBar.moreActions', { ns: 'shell' }) })}</p>}
            {/* A card can show the signed plan while the User story holds other text around it, which an edit then replaces. */}
            {editedTicket && <p className="factory-ask__quiet">{t(linear?.kind === 'ticket' && linear.replaces_story
              ? 'asks.linear.replacesStory' : 'asks.linear.savesToStory')}</p>}
            {open && linear?.kind === 'ticket' && <p className="factory-ask__quiet">{t('asks.linear.waits')}</p>}
            {draftPr && <DraftPrLines draft={draftPr} open={open} />}
            {repositoryReason && <p className="factory-ask__quiet">{repositoryReason}</p>}
            {outsideSandbox && <p id={sandboxLineId} className="text-sm text-ink-2">{t('asks.codexOutsideSandbox')}</p>}
            {pageQuestion && <p className="factory-ask__finding-source">{sourceLine()}</p>}
            {pageQuestion && open && !ask.sent_at && !tabOnly && !ask.secret &&
              <textarea ref={pageInput} className="field-textarea factory-ask__page-answer text-sm" rows={1} value={pageAnswer}
                disabled={!canAnswer && !fieldSending} readOnly={fieldSending} aria-busy={fieldSending || undefined}
                aria-label={t('asks.yourAnswer')} placeholder={t('asks.yourAnswer')}
                aria-describedby={radioGroupId + '-summary'} onChange={event => setPageAnswer(event.target.value)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey
                    || event.repeat || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  event.stopPropagation();
                  sendPageAnswer();
                }} />}
            {open && next && !proposal && <p role="note">{t('startBox.approvedPickUnavailable')}</p>}
            {!row && noReport}
            {!row && planShown && <>
              {planText && !summaryShown && <p className="whitespace-pre-wrap break-words">{planText}</p>}
              {planParts}
            </>}
            {/* Details shows the plan as its text, above. */}
            {!row && planOpenText && <PlanBox plan={planOpenText} label={t('asks.kinds.plan_review')} />}
            {estimate && <p className="factory-ask__estimate">{estimate}</p>}
            {codexWriterPlan && effortLine}
            {planLive && <>
              {planPicks && planRows ? <PlanPickRows picks={planPicks} rows={planRows} agent={noteAgent} disabled={!canAnswer}
                levels={claudeEffortLevels(agentRow?.pick?.model ?? null, modelMeta)} onChange={setRowsDraft} /> : effortLine}
              {/* Code mode's Revise field, which Keep planning hands to the
                  agent and Approve plan types into its Terminal. */}
              <Textarea className="factory-ask__plan-input text-sm" rows={1} value={note} onChange={setNote} disabled={!canAnswer}
                aria-label={t('asks.plan.input')} placeholder={t('asks.plan.input')} aria-invalid={planNoteTooLong}
                aria-describedby={planNoteTooLong ? radioGroupId + '-note-limit' : undefined} />
              {planNoteTooLong && <p role="alert" id={radioGroupId + '-note-limit'}>{t('handoff.noteLimit')}</p>}
            </>}
            {editingNote && (sendsBack || deniesWithNote) && <>
              <label className="factory-ask__question">{sendBackTo?.note
                ?? t(deniesWithNote ? 'asks.permission.note' : keepsPlanning ? 'asks.plan.keepPlanningNote' : 'handoff.note')}
                <Textarea ref={noteInput} className="factory-ask__note-input text-sm" rows={sendBackTo ? 4 : 2} placeholder={sendBackTo?.placeholder} aria-invalid={noteTooLong}
                  aria-describedby={[noteTooLong && radioGroupId + '-note-limit', sendBackTo && radioGroupId + '-note-keeps'].filter(Boolean).join(' ') || undefined} disabled={!canAnswer} value={note} onChange={setNote} />
              </label>
              {noteTooLong && <p role="alert" id={radioGroupId + '-note-limit'}>{t('handoff.noteLimit')}</p>}
              {sendBackTo && <p id={radioGroupId + '-note-keeps'} className="factory-ask__quiet">{sendBackTo.keeps}</p>}
            </>}
            {!row && autoHold}
            {proposalShown && !row && sentBackCards}
            {!proposalShown && launchNote}
            {proposalShown && !row && <ProposalStart ask={ask} removal={removal} proposal={proposal.proposal} startable={proposal.startable} route={route ?? undefined} workItemMode={workItemMode}
              refusalNote={launchNote} onAnswer={onAnswer} onOutcome={onOutcome} onStarted={onStarted} onStartRefused={() => setStartRefused(true)}
              ready={startReady} waits={startWaits} projectId={ask.project_id} recovery={recovery} models={models} modelMeta={modelMeta} onNotNow={notNow}
              underStart={headings.handoffFold && <HandoffFold text={headings.handoffFold} questionId={radioGroupId + '-summary'}
                onDetails={() => setDetailsOpen(true)} />} />}
            {/* A draft PR card's question and lines already say what Allow
                once runs, so the tool grant that every draft PR ask carries
                draws no box of its own. */}
            {ask.grant && !draftPr && !linear && !repositoryAdd && <PermissionRequest grant={ask.grant} named={Boolean(headings.grant)} />}
            {ask.grant && ask.kind === 'permission' && open && !tabOnly && !ask.secret && <PermissionChoices ask={ask} grant={ask.grant}
              disabled={!canAnswer} onChoose={choice => void send({ decision: choice.decision })} />}
            {agentQuestion && open && !ask.secret && ask.files && ask.files.length > 0 &&
              <QuestionHunks key={JSON.stringify([ask.project_id, ask.storeEpoch, askProjectionKey(ask), ask.ask_id])} askId={ask.ask_id} paths={ask.files} />}
            {ask.kind === 'question' && !pageQuestion && open && !ask.sent_at && !tabOnly && ask.questions.map((question, index) => {
              const reply = replyAt(index);
              /* The summary heading already shows a first question that repeats
                 it, so the heading names its group instead of a second legend. */
              const samePrompt = index === 0 && ((Boolean(ask.summary) && ask.summary === question.text)
                || (hookQuestion && ask.questions.length === 1));
              /* An engine or Anton question takes one value, as an MCP question
                 does, so its options are the same buttons. A pick sends a single
                 question; in a set, each pick stays marked until Send answer. A
                 pick names the option's value where Anton gives one. */
              if ((engine || anton || ((agentQuestion || hookQuestion) && ask.questions.length === 1)) && !question.multi_select) {
                const sendsOnPick = ask.questions.length === 1;
                if (compact) return <fieldset key={index} className="factory-ask__question" disabled={!canAnswer}
                  aria-labelledby={samePrompt ? radioGroupId + '-summary' : undefined}>
                  {!samePrompt && <><legend>{shortLine(question.text)}</legend><LegendText text={question.text} /></>}
                  {question.options.length > 0 && <div className="factory-ask__compact-options">{question.options.map((option, optionIndex) => {
                    const optionId = `${radioGroupId}-${index}-${optionIndex}`;
                    const suggested = question.suggested === option.label;
                    return <button key={option.label} type="button" className="factory-ask__compact-option" disabled={!canAnswer}
                      {...optionNaming(optionId, option, suggested)} onClick={() => {
                        const selected = { index, values: [optionValue(option)], text: null };
                        setReply(selected);
                        void send({ answers: [selected] });
                      }}><OptionText id={optionId} option={option} suggested={suggested} /></button>;
                  })}</div>}
                  {/* Enter sends the typed answer, as a pick sends its option.
                      Shift+Enter and a composing input method's Enter don't. */}
                  {takesTypedAnswer(question) && <Input className="factory-ask__compact-input text-sm" value={reply.text ?? ''}
                    aria-label={t('asks.yourAnswer')} placeholder={t('asks.compact.typeSomething')}
                    onChange={text => setReply({ index, values: [], text })}
                    onKeyDown={event => {
                      if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.repeat || event.nativeEvent.isComposing
                        || event.nativeEvent.keyCode === 229) return;
                      event.preventDefault();
                      event.stopPropagation();
                      const text = reply.text ?? '';
                      if (text.trim()) void send({ answers: [{ index, values: [], text }] });
                    }} />}
                </fieldset>;
                return <fieldset key={index} className="factory-ask__question" disabled={!canAnswer}
                  aria-labelledby={samePrompt ? radioGroupId + '-summary' : undefined}>
                  {!samePrompt && <><legend>{shortLine(question.text)}</legend><LegendText text={question.text} /></>}
                  {question.options.length > 0 && <div className="factory-ask__choices">{question.options.map((option, optionIndex) => {
                    const picked = !sendsOnPick && reply.values.includes(optionValue(option));
                    const optionId = `${radioGroupId}-${index}-${optionIndex}`;
                    const suggested = question.suggested === option.label;
                    return <Button key={option.label} size="sm" variant={picked ? 'tinted' : 'default'} disabled={!canAnswer}
                      {...optionNaming(optionId, option, suggested)} aria-pressed={sendsOnPick ? undefined : picked} onClick={() => {
                        const selected = { index, values: [optionValue(option)], text: null };
                        setReply(selected);
                        if (sendsOnPick) void send({ answers: [selected] });
                      }}><OptionText id={optionId} option={option} suggested={suggested} /></Button>;
                  })}</div>}
                  {takesTypedAnswer(question) && <label className="factory-ask__answer-label">{t('asks.yourAnswer')}
                    <Textarea className="factory-ask__answer-input text-sm" rows={2} value={reply.text ?? ''}
                      onChange={text => setReply({ index, values: [], text })} />
                  </label>}
                </fieldset>;
              }
              const headed = samePrompt || question.text === ask.summary;
              return <fieldset key={index} disabled={!canAnswer} className="code-question">
                {/* The card's heading already shows a lone question's text. */}
                <legend className={headed ? 'sr-only' : undefined}>{shortLine(question.text)}</legend>
                {!headed && <LegendText text={question.text} />}
                {question.options.map((option, optionIndex) => {
                  const optionId = `${radioGroupId}-${index}-${optionIndex}`;
                  const suggested = question.suggested === option.label;
                  return <label key={option.label} className="code-question__option flex items-start gap-2">
                    <input type={question.multi_select ? 'checkbox' : 'radio'} name={question.multi_select ? undefined : radioGroupId + '-' + index}
                      className="mt-0.5 shrink-0 accent-accent" {...optionNaming(optionId, option, suggested)}
                      checked={reply.values.includes(optionValue(option))}
                      onChange={event => {
                        const value = optionValue(option);
                        const values = question.multi_select
                          ? [...reply.values.filter(picked => picked !== value), ...(event.target.checked ? [value] : [])]
                          : [value];
                        const selected = { index, text: null, values };
                        setReply(selected);
                        if (ask.questions.length === 1 && !question.multi_select) void send({ answers: [selected] });
                      }} />
                    <OptionText id={optionId} option={option} suggested={suggested} />
                  </label>;
                })}
                {takesTypedAnswer(question) && <label className="factory-ask__answer-label">
                  <span>{t('asks.yourAnswer')}</span>
                  <Textarea className="factory-ask__answer-input text-sm" rows={2} value={reply.text ?? ''}
                    onChange={text => setReply({ index, values: [], text })} />
                </label>}
              </fieldset>;
            })}
            {ask.kind === 'question' && ask.state === 'answered' && ask.decision && <p>{ask.decision}</p>}
            {/* An Anton ask's one line counts its wait in whole minutes, from
                the snapshot's expires_at that every copy of the card reads, and
                says what Anton does once it runs out. */}
            {antonWaits ? seconds !== null && seconds > 0 && open && !ask.sent_at && !tabOnly && !movedOn
              && <p className="factory-ask__waits">{t(antonWaits, { minutes: Math.ceil(seconds / 60) })}</p>
              : <>
                {seconds !== null && !tabOnly && !movedOn && (seconds > 0 || !engine) && <p className="factory-ask__deadline">{t('asks.timeLeft', { time: new Intl.NumberFormat(currentLocale(), {
                  style: 'unit', unit: seconds > 60 ? 'minute' : 'second', unitDisplay: 'short',
                }).format(seconds > 60 ? Math.ceil(seconds / 60) : seconds) })}</p>}
                {ask.expiry_effect && ((open && ask.expires_at && !tabOnly && !movedOn) || ask.state === 'expired') &&
                  <p className="factory-ask__deadline">{t('asks.expiry.' + ask.expiry_effect)}</p>}
              </>}
            {(!row || detailsOpen) && <AskRefusal ask={ask} />}
            {open && ask.terminal_reason === 'still_asks' && <p>{t('asks.stillAsksInTerminal')}</p>}
            {open && ask.disconnected && <p>{t('asks.reconnecting')}</p>}
            {/* The card links to the earlier ask. A row's Details opens in
                a popup over the list, so there the row's own note links to it. */}
            {queued && (onShowEarlierAsk && !row
              ? <p id={queuedLineId}><Button variant="link" onClick={onShowEarlierAsk}>{earlierAskFirst}</Button></p>
              : <p id={queuedLineId}>{earlierAskFirst}</p>)}
            {open && !ask.sent_at && failure && <p role="alert">{failureText(failure, t)}</p>}
</>;

  if (history) {
    const answer = historyAnswer(ask, t, models);
    const at = closedAt(ask);
    /* A Claude Code agent's own plan shows in Details as it was approved or
       sent back, and its row, like a question's, reads the plan's first line
       or the question, never the tool. */
    const shownText = (handoff && !planShown) || longStop ? summary : hookPlan ? ask.plan || null : null;
    const hookAsked = hookPlan ? planFirstLine(ask.plan ?? '') || planWords?.ready : hookQuestionHeading(ask, t);
    const startLine = ask.proposal?.start_line.trim() ? ask.proposal.start_line : null;
    const chip = <span className={'factory-answer__chip factory-answer__chip--' + answer.tone} title={answer.text}>{answer.text}</span>;
    const note = sentBackNote ? <p className="factory-answer__note">{t('history.note', { note: sentBackNote })}</p> : null;
    /* Why an allowed draft PR didn't finish. The row keeps the reason's line
       breaks and shows its first lines. Details shows it in full after
       the test report (DraftPrLines), so its footer leaves it out. */
    const failed = draftPr?.failure ? <p className="factory-answer__note factory-answer__note--reason">
      <DraftPrFailureText repo={draftPr.repo} failure={draftPr.failure} /></p> : null;
    /* Details opens only on an ask with more than its one line to read: a
       hand-off, a plan, a Linear write, several questions, one of more than
       one line, a declared stop's summary of more than one, or a draft PR,
       whose read-only card holds its title, its body and why it didn't
       finish when it didn't. A permission or a Start's picks says all of it
       in the row. */
    const hasDetails = Boolean(ask.handoff || ask.plan || linear || estimate || ask.questions.length > 1 || headings.questionText || longStop || draftPr);
    return <>
      <div {...cardIdentity} ref={rowElement} className="factory-answer" role="listitem">
        {/* Only the work item's history names each row's agent and gives today's answers a clock column. */}
        <PastTime className="factory-answer__time" at={at} clockToday={Boolean(agent)} />
        <span id={`${historyId}-kind`} className="factory-answer__kind">{agent && <><span className="factory-answer__agent">{agent}</span><span className="factory-answer__sep">{' · '}</span></>}<span>{historyKind(ask, t)}</span></span>
        <div className="factory-answer__asked">
          <p id={`${historyId}-asked`} className="factory-answer__question" title={(draftPr ? draftPrQuestionText(draftPr, t) : linear ? linearHeading
            : repositoryLine ?? oneLineText(hookAsked ?? asked ?? summary)) || undefined}>
            {ask.kind === 'permission' && headings.grant ? headings.grant
              : draftPr || linear || repositoryAdd ? headings.question : antonHeading ?? oneLine(headings.next ?? hookAsked ?? asked ?? summary)}
          </p>
          {note ?? failed}
        </div>
        {chip}
        {hasDetails
          /* Named after the row, "Details Review · Sign-off Review pushed 2 fixes…", as an open ask's row names its own. */
          ? <Button id={`${historyId}-details`} size="sm" variant="subtle" className="factory-answer__details" onClick={() => setDetailsOpen(true)}
            aria-labelledby={`${historyId}-details ${historyId}-kind ${historyId}-asked`}>{t('asks.rows.details')}</Button>
          : <span aria-hidden="true" />}
      </div>
      {/* Details holds nothing to keep, such as a draft, so it renders only while open. */}
      {detailsOpen && <AskDetails open onClose={() => setDetailsOpen(false)} title={headings.next ?? label} subtitle={subtitle} content={detailsContent}>
        <article ref={cardElement} className="factory-ask factory-ask--details factory-ask--history" tabIndex={-1}>
          <div className="factory-ask-details__panel">
            {shownText ? <div className="factory-ask-details__text">
              <AskText text={shownText} headingShift={1} />
            </div> : <DetailsQuestion headings={headings} />}
            <div className="factory-ask__rest">{restContent}</div>
            {startLine && <div className="code-decision-tray__detail">
              <p className="text-xs text-ink-3">{t('asks.startLine')}</p>
              <pre>{startLine}</pre>
            </div>}
          </div>
          <footer className="factory-answer__footer">
            <PastTime at={at} />
            <div>{note}</div>
            {chip}
          </footer>
        </article>
      </AskDetails>}
    </>;
  }

  if (row) {
    /* The text the popup's first tab shows: the hand-off, the plan, a Claude
       Code agent's own plan while it waits, a proposal's summary, or a
       declared stop's of more than one line, as Markdown with its line breaks
       as written. */
    const detailsText = planShown ? planText : planOpenText ?? (handoff || proposalShown || longStop ? summary : null);
    const textTab = detailsText !== null || Boolean(planParts);
    const checksTab = proposalShown;
    const tabs: DetailsTab[] = [...(textTab ? ['text' as const] : []), ...(checksTab ? ['checks' as const] : [])];
    const tab = tabs.includes(detailsTab) ? detailsTab : tabs[0];
    const textPanel = <div className="factory-ask-details__text">
      {detailsText && <AskText text={detailsText} headingShift={1} />}
      {planParts}
      {noReport}
    </div>;
    /* The row's kind column reads a sign-off as Sign-off, as History's does
       and the boards draw it. */
    /* A Send back's redo says "Sent back" in the row's narrow kind column,
       and its Start names the agent ("Start Plan again"); its card and
       Details keep the whole "Plan's draft is sent back". */
    /* A queued Start says what it waits on. One that waits by itself names its
       agent, and one that needs the person asks for the Start again. */
    const queue = open && proposalShown ? ask.queued_start ?? null : null;
    const queueShown = errorMessage === null ? queue : null;
    const queueWaits = queueShown !== null && waitsInQueue(ask);
    const queueLine = queueShown && queueWords(queueShown, startedAgent, (keptPick ?? ask.proposal)?.harness, t);
    const rowKind = errorMessage !== null ? t('asks.rows.error')
      : queueWaits ? startedAgent
      : handoff?.sent_back && headings.next && !queueShown ? t(workWordKey('sent_back'), { ns: 'factoryInbox' })
        : headings.next ?? (ask.kind === 'sign_off' ? t('asks.kinds.sign_off') : kind);
    /* A Claude Code agent's own plan and question name their tool in the
       summary, so the row says what is ready, or asks the question. */
    const hookLine = planWords ? planWords.ready : hookQuestion ? hookQuestionHeading(ask, t) ?? summary : null;
    /* A permission's line draws a lone path in two parts, so a cut keeps
       the part that tells it from its agent's other asks (pathParts). The
       line's words in one run then name the row, as a line in one piece
       names its own (AskRow's label). */
    const rowGrant = errorMessage === null && ask.kind === 'permission' && headings.grant ? ask.grant : null;
    const grantLine = rowGrant ? grantQuestion(rowGrant, t, otherPaths) : null;
    const rowLabel = rowGrant && lonePath(rowGrant) !== null ? nodeText(grantLine) : undefined;
    /* A Send back's redo, kept as a Start until its agent runs, says in
       Cowork's words what happens next, from the agent's name and the note
       the user sent it back with. It never shows the hand-off's summary,
       whose words and page ids are the agent's; Details keeps it whole. */
    const sentBackRow = Boolean(handoff?.sent_back) && proposalShown && !queueShown;
    const redoAgent = sentBackRow && proposal ? t('writers.' + proposal.proposal.flow_agent, { ns: 'factoryLibrary' }) : null;
    const sentBackLine = redoAgent === null ? null : sentBackNote ? t('handoff.sentBackLine', { agent: redoAgent, note: sentBackNote })
      : t('handoff.sentBackLineNoNote', { agent: redoAgent });
    const rowText: ReactNode = errorMessage ?? queueLine?.text ?? sentBackLine ?? grantLine ?? repositoryLine ?? antonHeading ?? oneLine(hookLine ?? detailsText ?? asked ?? summary);
    const rowTitle = errorMessage ?? queueLine?.text ?? sentBackLine ?? (ask.kind === 'permission' && headings.grant ? undefined
      : repositoryLine ?? antonHeading ?? oneLineText(hookLine ?? detailsText ?? asked ?? summary));
    /* An error's Details opens where its failure and Retry show: a Start's
       on the Before tab, and an answer's beside the answer. A Start that
       needs a repository first opens there too, on that question. */
    function openDetails() {
      if (startState?.asks || (errorMessage !== null && !failedAnswer && proposalShown)) setDetailsTab('checks');
      setDetailsFocus(null);
      setDetailsOpen(true);
    }
    /* A Start that waits for a warning's confirmation opens Details on the warning. */
    function reviewStart() {
      openDetails();
      setDetailsTab('checks');
    }
    /* Plan's Review and sign off opens Details on the draft with its Sign
       off focused, and sends nothing itself. */
    function reviewDraft() {
      setDetailsFocus('primary');
      setDetailsOpen(true);
    }
    /* A row carries the answers that need nothing typed: a question's fields,
       a send-back's note and Remember's rule wait in Details. A Claude Code
       agent's plan offers Approve plan, with the input the user typed in
       Details, and Keep planning waits in Details. A sign-off whose `then`
       the sidecar sent carries its hand-off's buttons (HandOffActions):
       Send back, which opens its note in a popover under it, Stop here, and the
       primary named for the next stage, joined to that stage's picks pill,
       whose one click signs off and starts it. Plan's draft with
       no `then` offers no Sign off on its row: its row's Review and sign off
       opens Details, where the draft shows and Sign off waits. */
    const typed = pageQuestion || ask.kind === 'question';
    const namedSignOff = handoff?.kind === 'sign_off' && signOffThen !== null;
    const planDraft = handoff?.kind === 'sign_off' && handoff.flow_agent === 'start_work' && !namedSignOff;
    const showPrimary = !typed && !proposalShown && !planDraft;
    /* The draft's Sign off is on in Details under the same conditions.
       askTabOnly counts a secret ask as one its terminal answers. */
    const reviewSignOff = planDraft && open && !tabOnly && Boolean(openedSeq);
    const showSecondary = !sendsBack && ask.kind !== 'question' && !hookPlan;
    /* A Claude Code agent's own question of one choice among a few takes a
       click on the row. Any other waits in Details, which the row's Answer
       opens, for its several picks, its typed answer and Send answer. */
    const answerable = hookQuestion && open && !tabOnly && !ask.secret && !ask.sent_at;
    /* A Factory agent's question and a page's question take their answer in
       Details alone, which the row's Answer opens. */
    const answersInDetails = typed && !hookQuestion && open && !tabOnly && !ask.sent_at;
    const [onlyQuestion] = ask.questions;
    const rowChoices = answerable && ask.questions.length === 1 && !onlyQuestion.multi_select
      && onlyQuestion.options.length > 0 && onlyQuestion.options.length <= ROW_CHOICES_MAX ? onlyQuestion.options : null;
    const startOff = proposalShown && startState !== null && !startState.canStart && !startState.busy && (startState.refused > 0 || startState.asks);
    /* Retry sends a failed answer again when sending again can work. A
       Start's Retry is in Details, and a refusal that stands, Anton's
       included, has only Details. */
    const resend = failedAnswer !== null && RESENDABLE_FAILURES.has(failedAnswer);
    /* An open row says what the card says under the question, and its
       buttons point at it. Why its answers are off behind an earlier ask
       takes a line of its own under the row, with a link to that ask's row
       where the list shows it. That a Codex tab may run the command outside
       its sandbox sits beside the buttons: the note gives way before the
       row's line does (ask-cards.css) and shows whole in the app's hint on
       hover, which opens beside it. */
    const noteShows = errorMessage === null && !startOff && status === 'open';
    const heldLine = noteShows && queued ? <p id={rowNoteId} className="factory-ask-row__held">{onShowEarlierAsk
      ? <Button variant="link" onClick={onShowEarlierAsk}>{earlierAskFirst}</Button>
      : earlierAskFirst}</p> : null;
    const sandboxNote = noteShows && !queued && outsideSandbox ? t('asks.codexOutsideSandbox') : null;
    const describedBy = heldLine || sandboxNote ? rowNoteId : undefined;
    /* The popover's repeated row names the Terminal; Details opens it. */
    const terminalInDetails = inPopover && status === 'terminal' && showTerminal;
    const rowLink = !terminalInDetails && link;
    /* A failed row's one button is Retry. Any other's are its answers: the
       card's own, or the row's, such as Answer, which AskButtons counts. */
    const rowActions: AskButtonsProps['actions'] = errorMessage !== null ? {} : {
      primary: showPrimary && !handOffShown ? actions.primary : null,
      secondary: linkAnswers ? rowLink || null : !showSecondary || handOffShown ? null : deniesWithNote ? rowDeny.secondary : actions.secondary,
      /* A plan's row has one answer, so its Details holds Open the agent. */
      overflow: [deniesWithNote ? rowDeny.overflow : !hookPlan && actions.overflow, !linkAnswers && rowLink],
    };
    /* The start's Retry runs it again on the pick it kept. What waits on the
       person's review has only Details, which opens on it, and so does
       Anton's refusal, which stands. A refusal that turns Start off by
       itself, as MindsHub's does, has its own Retry there, and so has a
       check that didn't read. An answered ask whose saved go this list didn't
       read has no Start to press. */
    const endedBy = endedStart?.kind === 'held' ? endedStart.held.by : null;
    const endStands = endedBy === 'checks' || endedBy === 'skills' || antonEnd !== null;
    const retryInDetails = (startOff && endedStart?.kind === 'refused' && startState.failed && startState.refused === 1)
      || (endedStart !== null && startState !== null && startState.unread) || (ask.state === 'answered' && !recovery);
    const startLabel = startEnd && !endAsksForStart(startEnd) ? t('asks.rows.retry') : handoff?.sent_back ? t('handoff.startAgain', { agent: startedAgent }) : undefined;
    const retryStart = endedStart === null || endStands ? null
      : retryInDetails ? <Button key="retry" size="sm" onClick={openDetails}>{t('asks.rows.retry')}</Button>
      : startOff ? null : <RowStartButton key="start" state={startState} content={detailsContent} onReview={reviewStart} label={startLabel} />;
    const gitFailures = startEnd?.kind === 'refused' && startEnd.refusal.code === 'branch_refused' && startEnd.refusal.refusal.error === 'git_failed'
      ? startEnd.refusal.refusal.failures : null;
    const endReason = startEnd && !endSaidAbove && !antonEnd ? <p className="factory-ask-row__why" role={announce && !startEndWaits(startEnd) ? 'alert' : undefined}
      data-failed={startEndFailed(startEnd) ? '' : undefined}>{startEndLine(startEnd, startedAgent, (startRecord?.pick ?? ask.proposal)?.harness, t)}</p> : null;
    /* No start of this ask ended, as in Auto, which sends none for a work item
       that names no repository. The row then says what its Start needs. */
    const needNote = startOff && startState.asks && !startEnd ? <p className="factory-ask-row__why">{t('worktree.refused.noRepository')}</p> : null;
    const endNote = endReason || needNote || gitFailures ? <>
      {endReason ?? needNote}
      {gitFailures && <FailedRepositories failures={gitFailures} removal={removal} />}
    </> : null;
    /* While another agent still works in the folder, the row says that its
       Start waits for that agent, as the card does, unless Auto's own start
       already says so. */
    const offerNote = !queue && errorMessage === null && proposalShown && !startOff && !(startEnd && startEndWaits(startEnd))
      ? startState?.queueOffer ?? null : null;
    const queueDetail = queueLine?.detail ?? offerNote;
    const queueNote = queueDetail || queuedCancel.line ? <>
      {queueDetail && <p className="factory-ask-row__queue">{queueDetail}</p>}
      {queuedCancel.line && <p className="factory-ask-row__queue" role="status">{queuedCancel.line}</p>}
    </> : null;
    const cancelQueue = queue && <CancelQueuedStart key="cancel" queued={queuedCancel} />;
    /* A launch that held on warnings alone goes past them, as the card's Start does. */
    const warned = queue?.hold?.checks.length && queue.hold.checks.every(check => check.level === 'warning');
    const answers = endedStart ? [retryStart, cancelQueue] : queueShown ? [
      queueShown.waits_on === 'end_agent' && <EndQueueHolder key="end" queue={queueShown} />,
      !queueWaits && queueShown.waits_on !== 'end_agent' && !startOff && <RowStartButton key="start" state={startState} content={detailsContent} onReview={reviewStart}
        label={warned ? t('launch.startAnyway') : startLabel} />,
      cancelQueue,
    ] : errorMessage !== null
      ? (resend ? <Button size="sm" onClick={() => { if (lastAnswer.current) answerAgain(lastAnswer.current); }}>{t('asks.rows.retry')}</Button>
        : !failedAnswer && !failedStart?.antonRefusal && <Button size="sm" onClick={openDetails}>{t('asks.rows.retry')}</Button>)
      : [
        handOffShown && <HandOffForward key="forward" handOff={handOff} describedBy={[describedBy, nextNotesId].filter(Boolean).join(' ') || undefined} />,
        rowChoices?.map(option => <Button key={option.label} size="sm" disabled={!canAnswer} title={option.description ?? undefined}
          aria-describedby={describedBy} onClick={() => void send({ answers: [{ index: 0, values: [optionValue(option)], text: null }] })}>{option.label}</Button>),
        ((answerable && !rowChoices) || answersInDetails) && <Button key="answer" size="sm" variant="primary" aria-describedby={describedBy}
          onClick={openDetails}>{t('asks.rows.answer')}</Button>,
        reviewSignOff && <Button key="review" size="sm" variant="primary" aria-keyshortcuts="Meta+Enter" aria-describedby={describedBy} onClick={reviewDraft}>
          {t('asks.rows.reviewSignOff')}<kbd aria-hidden="true" className="ml-1 text-xs opacity-75">⌘↵</kbd></Button>,
        proposalShown && !startOff && <RowStartButton key="start" state={startState} content={detailsContent} onReview={reviewStart} label={startLabel} />,
      ];
    /* A row too narrow for Send back holds it in ⋯, and there it opens Details
       on the note, since the menu's item has no popover to hang one from. */
    const folding: AskButtonsProps['folding'] = errorMessage === null && handOffShown && sendBackTo ? {
      button: <HandOffSendBack handOff={handOff} describedBy={describedBy} notePopover />,
      item: { label: sendBackTo.open, disabled: !canAnswer, offReason, onClick: () => { setEditingNote(true); openNote(); } },
    } : null;
    /* The note that says what Allow lets Codex do, and the line under the
       row that says why the answers are off, show in place of a Claude Code
       plan's input state. */
    const rowNote = queueWaits ? null : errorMessage !== null ? endedStart && startOff && !retryInDetails ? <StartOffNote /> : null : startOff ? <StartOffNote />
      /* A redo waits on its Start, so it shows no state, such as its closed sign-off's Answered. */
      : status !== 'open' && !sentBackRow ? <span className="factory-ask-row__state">{t(terminalInDetails ? 'asks.rows.terminalTab' : 'asks.states.' + status)}</span>
      : sandboxNote ? <Tooltip content={sandboxNote} side="top" align="start" className="break-words">
        <span id={rowNoteId} className="factory-ask-row__note">{sandboxNote}</span></Tooltip>
      : heldLine ? null : planInputState;
    /* ⌘↵ presses the row's Start or primary. A Claude Code agent's plan
       takes the platform's chord, as its Details does. */
    function rowKey(event: KeyboardEvent<HTMLDivElement>) {
      if (!(hookPlan ? isRowKey(event, mac) : isRowStartKey(event))) return;
      if (proposalShown) { event.preventDefault(); startFromRow({ state: startState, content: detailsContent, onReview: reviewStart }); }
      else if (reviewSignOff) { event.preventDefault(); reviewDraft(); }
      else if (showPrimary && actions.primary?.shortcut && !actions.primary.disabled) { event.preventDefault(); actions.primary.onClick?.(); }
    }
    /* On the stage line, the row's note and buttons end the line, in a
       group named as the row is, with no Details button: the line's Sign-off
       step opens Details. An answer that failed says so beside its Retry.
       Why the answers wait, and a refusal, take their own line under them. */
    const shown = inLine ? <div role="presentation" className="factory-ask-line" onKeyDown={rowKey}>
      <div ref={rowElement} role="group" aria-label={[rowKind, rowTitle].filter(Boolean).join(' ')} tabIndex={-1}
        className="factory-ask-line__controls" data-tone={errorMessage !== null ? 'error' : 'ask'} {...cardIdentity} data-factory-ask-kind={ask.kind}>
        <div ref={liveRegion} role="status" aria-live="polite" className="sr-only" />
        {tag && <AutoTag kind={tag} />}
        {rowNote}
        {errorMessage !== null && <span className="factory-ask-line__error">{errorMessage}</span>}
        <AskButtons actions={rowActions} describedBy={describedBy} folding={folding}>{answers}</AskButtons>
      </div>
      {replacesEdit}
      {ticketBehind}
      {heldLine}
      {!detailsOpen && <AskRowRefusal ask={ask} />}
      {stageLine?.under && createPortal(nextNotes(nextStartId), stageLine.under)}
    </div> : <>
      <AskRow tone={errorMessage !== null ? 'error' : 'ask'}
        icon={<AskRowIcon kind={ask.kind} tone={errorMessage !== null ? 'error' : 'ask'} pageQuestion={pageQuestion} sentBack={sentBackRow} waits={queueWaits} />}
        kind={rowKind} text={rowText} label={rowLabel} title={rowTitle} description={estimate} note={<>{tag && <AutoTag kind={tag} />}{rowNote}</>}
        reason={errorMessage === null ? repositoryReason ?? undefined : undefined}
        supplement={heldLine || autoHold || replacesEdit || ticketBehind || endNote || queueNote ? <>{replacesEdit}{ticketBehind}{heldLine}{queueNote}{autoHold}{endNote}</> : undefined} actions={rowActions} actionsDescribedBy={describedBy} folding={folding} onDetails={repositoryAdd ? undefined : openDetails} rowRef={rowElement} onKeyDown={rowKey}
        data={{ ...cardIdentity, 'data-factory-ask-kind': ask.kind, 'data-plan-row': ask.kind === 'plan_review' || estimate ? '' : undefined,
          'data-tagged': tag ? '' : undefined, 'data-start-ended': endNote ? '' : undefined, 'data-sent-back': sentBackRow ? '' : undefined,
          'data-queue': queueWaits ? 'waits' : queueShown || offerNote ? 'asks' : undefined }}
        live={<div ref={liveRegion} role="status" aria-live="polite" className="sr-only" />}>
        {answers}
      </AskRow>
      {nextNotes(nextStartId)}
      {untypedAlert && <div className="factory-ask-row__untyped">{untypedAlert}</div>}
      {proposalShown && sentBackCards}
      {!detailsOpen && <AskRowRefusal ask={ask} />}
    </>;
    return <>
      {shown}
      <AskDetails open={detailsOpen} onClose={() => setDetailsOpen(false)} title={headings.next ?? label} aside={suggester} subtitle={subtitle}
        content={detailsContent} initialFocus={detailsFocus ? () => detailsContent.querySelector<HTMLElement>(DETAILS_FOCUS[detailsFocus]) : undefined}>
        <div role="presentation" className="contents" onKeyDown={keyDown}>
          <article ref={cardElement} className="factory-ask factory-ask--details" tabIndex={-1}>
            {/* Both tabs share the content below, which stays mounted, so there is no TabPanel.
                The strip mounts as Details opens: Base UI gives a tab stop only to tabs that
                mount inside the document, and the kept content first renders outside it. */}
            {detailsOpen && tabs.length > 1 && <Tabs className="factory-ask-details__tabs" value={tab} onValueChange={value => setDetailsTab(value as DetailsTab)}>
              <TabList variant="pill" activateOnFocus className="flex-wrap" aria-label={headings.next ?? label}>{tabs.map(name => <Tab key={name} value={name}>
                {name === 'text' ? t(planShown ? 'asks.details.plan' : handoff ? 'asks.details.handoff' : 'asks.details.proposal')
                  : t('launch.before', { agent: proposal ? t('writers.' + proposal.proposal.flow_agent, { ns: 'factoryLibrary' }) : kind })}
                {name === 'checks' && startState !== null && startState.refused > 0
                  && <span className="factory-ask-details__refused">{t('asks.details.refused', { count: startState.refused })}</span>}
              </Tab>)}</TabList>
            </Tabs>}
            <div className="factory-ask-details__notes">{keptNote}{detailsOpen && autoHold}</div>
            {proposalShown ? <ProposalStart ask={ask} removal={removal} proposal={proposal.proposal} startable={proposal.startable} route={route ?? undefined} workItemMode={workItemMode}
              refusalNote={launchNote} onAnswer={onAnswer} onOutcome={onOutcome} onStarted={onStarted} onStartRefused={() => setStartRefused(true)}
              ready={startReady} waits={startWaits} projectId={ask.project_id} recovery={recovery} models={models} modelMeta={modelMeta} onNotNow={notNow}
              details={{ showChecks: tab === 'checks', onShowChecks: () => setDetailsTab('checks'), onState: setStartState, lead: <>
                {textPanel}
                <div className="factory-ask__rest">{restContent}</div>
              </> }} /> : <>
              <div className="factory-ask-details__panel">
                {textTab ? textPanel : <DetailsQuestion headings={headings} id={radioGroupId + '-summary'} />}
                <div className="factory-ask__rest">{restContent}</div>
                {answerBelow && <p className="factory-ask__answer-below">{t('asks.answerBelow')}</p>}
              </div>
              {handOffShown ? <>
                <HandOffActions handOff={handOff} overflow={actions.overflow} describedBy={detailsNotesId} className="factory-ask-details__actions" />
                {replacesEdit}
                {nextNotes(nextStartId + '-details')}
              </> : <DetailsActions actions={terminalInDetails ? linkedActions : actions} />}
            </>}
          </article>
        </div>
      </AskDetails>
      {stopHereConfirm}
    </>;
  }

  /* The card's keys, and a focus on the card itself, which unfolds it, bubble to
     the wrapper, which only catches them. A closed Anton card (answered,
     answered in its chat, or withdrawn) takes the closed row's neutral frame,
     so it never reads as a question that still waits. A draft PR card draws
     no who-line while it is open. A supplied test report names the agent
     that asked. In an Auto work item the card draws the line too, for its
     tag, as the Auto line board draws it. A Linear card always draws the
     line, since any agent on the work item may ask and nothing else on the
     card names it. Neither card folds, and their line is plain text. */
  const cardClass = linear ? 'factory-ask factory-ask--linear' : draftPr ? 'factory-ask factory-ask--draft-pr' : anton && !open ? 'factory-ask factory-ask--closed'
    : planLive || planOpenText ? 'factory-ask factory-ask--plan' : compact ? 'factory-ask factory-ask--compact'
    : ask.kind === 'permission' ? 'factory-ask factory-ask--permission' : 'factory-ask';
  const textUnder = headings.handoffText ?? headings.questionText;
  /* Who a compact card names: the agent as the line names it, else its kind
     where the row is known. A card that knows no agent names the question. */
  const compactAsker = compact ? agent || (agentRow && agentTitle(t, agentRow)) || ask.agent_name : null;
  return (<>
    <div role="presentation" className="contents"
      onFocus={event => { if (event.target === cardElement.current) setFolded(false); }}
      onKeyDown={folded ? undefined : keyDown}>
    <article {...cardIdentity} ref={cardElement} className={cardClass} tabIndex={-1}>
      <div ref={liveRegion} role="status" aria-live="polite" className="sr-only" />
      <DecisionTray focusOnMount={false} label={endedSummary ?? label}
        actions={folded ? undefined : handOffShown ? { leading: <HandOffActions handOff={handOff} overflow={linkedActions.overflow} describedBy={nextNotesId} /> } : linkedActions}>
        <div className="factory-ask__body">
          {/* Folding a waiting plan draws its line, which takes the focus, as Escape's fold does. */}
          {chatDraft ? <TaggedLine kind={tag}>
            {linear ? <div className="factory-ask__draft-banner">
              <span className="factory-ask__draft-label">{linear.kind === 'sub_issues' ? t('asks.linear.subIssuesBanner') : linearHeading}</span>
              <PlanLineWait openedAt={ask.opened_at} />
            </div> : <p className="factory-ask__line">{asker}</p>}
          </TaggedLine> : (draftPr || linear) ? (linear || status !== 'open' || tag) && <TaggedLine kind={tag}><p className="factory-ask__line">{line}</p></TaggedLine>
            /* A compact card names who asks, with its wait at the right, in
               place of the line that folds the card. */
            : compact ? <TaggedLine kind={tag}><p className="factory-ask__compact-head">
              <MessageCircle aria-hidden size={13} strokeWidth={1.8} />
              <span>{compactAsker ? t('asks.compact.asks', { agent: compactAsker }) : kind}</span><PlanLineWait openedAt={ask.opened_at} />
            </p></TaggedLine>
            : <TaggedLine kind={tag}><button type="button" ref={summaryButton} aria-expanded={!folded} onClick={() => {
              if (planLive && !folded) focusPlanCard.current = true;
              setFolded(!folded);
            }} className="factory-ask__line">{line}</button></TaggedLine>}
          {headings.next && <div className="factory-ask__next-head">
            <h3 className="code-decision-tray__question factory-ask__next">{headings.next}</h3>{suggester}
          </div>}
          {chatDraft && status !== 'open' && <p className="factory-ask__quiet">{t('asks.states.' + status)}</p>}
          {chatDraft && !linear && <ScrollBox label={label} text={ask.summary} id={radioGroupId + '-summary'}
            className="factory-ask__summary factory-ask-details__text" frameClassName="factory-ask__summary-frame">
            <AskText text={ask.summary} headingShift={2} />
          </ScrollBox>}
          {!chatDraft && headings.question && <h3 id={radioGroupId + '-summary'} className="code-decision-tray__question">{headings.question}</h3>}
          {/* The text of a hand-off's or a declared stop's summary, or of a
              question, of more than one line, under the one line that names
              it. A folded card keeps the line. */}
          {!chatDraft && textUnder && !folded && <SummaryBox label={handoff ? t('asks.details.handoff') : kind}
            text={textUnder} questionId={radioGroupId + '-summary'} onDetails={() => setDetailsOpen(true)} />}
          {folded && estimate && <p className="factory-ask__estimate">{estimate}</p>}
          {(!folded || (proposal && (open || !recovery))) && <div className="factory-ask__rest" hidden={folded}>{restContent}</div>}
          {/* The words Cowork didn't type stay in view, folded or closed. */}
          {untypedAlert}
        </div>
      </DecisionTray>
      {!folded && replacesEdit}
      {!folded && nextNotes(nextStartId)}
      {planLive && canAnswer && !folded && <p className="factory-ask__keys">{t('asks.plan.keys')}</p>}
    </article>
    {answerBelow && <p className="factory-ask__answer-below">{t('asks.answerBelow')}</p>}
    </div>
    {wholeText}
    {stopHereConfirm}
  </>);
}
