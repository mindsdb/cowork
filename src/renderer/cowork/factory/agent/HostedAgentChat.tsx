/*
 * A hosted Claude Code or Codex tab agent's Chat: Cowork's read-only view of
 * the session the agent's Terminal runs, built from its stored events
 * (useSessionEvents.ts) as one flat list (chatModel.ts). Prompts are Code
 * mode's user bubbles, steps are Code mode's step rows, and replies render
 * as Code mode's answers do.
 *
 * Drafts awaiting approval follow the transcript in the same column, and so
 * does the question a work item's stage row asks, above the composer. The
 * page keeps other asks in its strip. A note under an item and its Open
 * Terminal link explain what the Chat can't show. The Chat never types into
 * the agent's terminal: its composer, at the foot (HostedAgentComposer.tsx),
 * sends through desktop main's send queue. A prompt in the Terminal that opens
 * no ask, such as Claude Code's folder trust question, shows as the Agents
 * row's own line above the history, with the same link, and with Answer
 * first where the Project's trust question answers a folder it waits on.
 *
 * Once the history loads, the Prompts rail (ChatOutline.tsx) sits to the
 * right of the transcript and its composer, with an entry per prompt.
 *
 * The items come in runs by the step of the agent's flow they happened in
 * (stepGroups in chatModel.ts), each under its step's header: a step the
 * agent left reads Done with the time the next step began, and the last
 * step reads the agent's state when the page gives it. A last step that is a
 * stop the user approved reads Done with the approval's time, as the stage
 * row and the agent's step row read it. Each header sticks
 * to the top of the transcript while its run is in view, so the step at
 * the top of the view always shows. The report that opens a run shows as
 * its header alone. Items before the agent's first report show with no
 * header.
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { declaredLabel } from '../agentSteps';
import type { ClaudeTrustWaitFolder, HostedHarness, StageStepDefinition } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import type { Translate } from '../../../../shared/i18n/translate';
import { ChatScroller } from '../../components/chat/ChatScroller';
import { TurnActions } from '../../components/chat/TurnActions';
import { UserTurn } from '../../components/chat/UserTurn';
import { SessionStartLine } from '../subSessions/SessionStartLine';
import { useStickToBottom } from '../../components/chat/useStickToBottom';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { inDetail } from '../../code/EventTimeline';
import { StepRow } from '../../components/steps/StepRow';
import type { StepIconName } from '../../components/steps/stepIcons';
import '../../code/code.css';
import { trustAnswerLabel } from '../agents/terminalPromptText';
import { clockTime, dateTitle, dayLabel, stepTimeLabel, stepWords } from '../inbox/inboxLabels';
import { isDeclaredStop, workWordKey } from '../inbox/stageState';
import type { WatchCause } from '../inbox/inboxModel';
import { useNow } from '../inbox/useNow';
import { PartTime } from '../parts';
import { ClaudeTrustWaitQuestion } from '../projects/ClaudeTrustWait';
import { StaleBar } from '../StaleBar';
import { chatModel, type ChatItem, type ChatNote, type ChatStep } from './chatModel';
import { ChatOutline } from './ChatOutline';
import { CoworkLine } from './CoworkLine';
import { useSessionEvents, type StorePosition } from './useSessionEvents';
import './factory-chat.css';
import './hosted-chat.css';

export interface HostedAgentChatProps {
  definitions?: readonly StageStepDefinition[];
  /* The stops of `definitions` the user approved, each with the approval's
     time or null (answeredSkillStops); none when absent. */
  approvedStops?: ReadonlyMap<string, string | null>;
  sessionId: string;
  harness: HostedHarness;
  /* The agent's title, as its page names it: "Build". */
  agentName: string;
  /* The row's watch_level; null before the row loads. */
  watchLevel: string | null;
  /* The row's watch_cause, why it watches less than every hook; null at
     full watch, while a launch waits for its first hook, and before the
     row loads. */
  watchCause: WatchCause | null;
  /* The Agents row's own line while the agent waits on a prompt in its
     Terminal that opens no ask (terminalPromptText), such as Claude Code's
     folder trust question; null otherwise. */
  terminalPrompt: ReactNode;
  /* The first folder a Claude Code agent waits to trust, with its Project,
     while the Project's trust question answers a folder it waits on
     (trustWaitAnswer): the notice then offers Answer before Open Terminal.
     null otherwise. */
  trustWait: { readonly projectId: string; readonly folder: ClaudeTrustWaitFolder } | null;
  /* The row's records_deleted; null before the row loads. */
  recordsDeleted: boolean | null;
  /* Where the window's last snapshot read the store, which the Chat follows
     from while its route answers 404; null before the snapshot loads. */
  store: StorePosition | null;
  /* The Chat is the page's visible section. */
  active: boolean;
  /* Selects the page's Terminal section. */
  onOpenTerminal: () => void;
  /* A finished session can outlive the output that Chat's notes refer to. */
  terminalMissing?: boolean;
  /* Mount point for the cards that follow the transcript: the agent page's
     drafts, or the stage row's asked card on a work item's page. */
  draftSlot?: (node: HTMLDivElement | null) => void;
  /* Drawn under the chat: the agent's composer. */
  footer?: ReactNode;
  /* The words the current step's header reads after its name, such as
     "Needs you"; absent or null for none. */
  stepState?: string | null;
  /* The words in place of `stepState` while the current step is a stop of
     `definitions` that the user hasn't approved; `stepState` when absent. */
  stopState?: string | null;
  /* Whether the Prompts rail shows beside the transcript; true when absent.
     A work item's session window has none, since its step headers do the
     rail's job. */
  outlineRail?: boolean;
}

/* Each note's words, by harness. A cut's note sends a Claude Code tab's
   reader to Ctrl+O, Claude Code's transcript key, in the Terminal; a Codex
   tab's names no key. */
const NOTE_KEYS: Readonly<Record<HostedHarness | 'saved', Readonly<Record<ChatNote, string>>>> = {
  saved: {
    prompt_cut: 'agent.chatView.savedNotes.promptCut',
    reply_cut: 'agent.chatView.savedNotes.replyCut',
    input_cut: 'agent.chatView.savedNotes.inputCut',
    output_cut: 'agent.chatView.savedNotes.outputCut',
    answer_length: 'agent.chatView.savedNotes.answerLength',
    command_not_stored: 'agent.chatView.savedNotes.commandNotStored',
  },
  claude_code: {
    prompt_cut: 'agent.chatView.notes.promptCut',
    reply_cut: 'agent.chatView.notes.replyCut',
    input_cut: 'agent.chatView.notes.inputCut',
    output_cut: 'agent.chatView.notes.outputCut',
    answer_length: 'agent.chatView.notes.answerLength',
    command_not_stored: 'agent.chatView.notes.commandNotStored',
  },
  codex_tab: {
    prompt_cut: 'agent.chatView.codexNotes.promptCut',
    reply_cut: 'agent.chatView.codexNotes.replyCut',
    input_cut: 'agent.chatView.codexNotes.inputCut',
    output_cut: 'agent.chatView.codexNotes.outputCut',
    answer_length: 'agent.chatView.notes.answerLength',
    command_not_stored: 'agent.chatView.notes.commandNotStored',
  },
};

/* Each tool's icon, as Code mode's step rows draw the same work. */
const TOOL_ICONS: Readonly<Partial<Record<string, StepIconName>>> = {
  Bash: 'command', shell: 'command', exec_command: 'command', local_shell: 'command',
  Read: 'read', Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit', apply_patch: 'edit',
  Grep: 'search', Glob: 'search', WebSearch: 'search', LS: 'list', TodoWrite: 'plan', ExitPlanMode: 'plan',
};

/**
 * What Cowork can't see of the agent while its hooks don't reach it, from
 * the row's watch level, its cause and the harness; null at full watch. A
 * launch sets `none` with no cause until the agent's first hook, so the
 * starting agent shows no line until the sidecar knows its watch.
 */
export function degradedLine(t: Translate, harness: HostedHarness, watchLevel: string | null, watchCause: WatchCause | null): string | null {
  if (harness === 'claude_code' && watchLevel === 'agent_list') return t('agent.chatView.degraded.agentView');
  if (harness === 'codex_tab' && watchLevel === 'telemetry') return t('agent.chatView.degraded.telemetry');
  if (watchLevel === 'none' && watchCause !== null) return t('health.watch.none');
  return null;
}

/* A file's text as a Write sent it, or the input as it is. */
function inputText(input: unknown): string {
  if (typeof input === 'string') return input;
  const content = typeof input === 'object' && input !== null && 'content' in input ? input.content : undefined;
  return typeof content === 'string' ? content : JSON.stringify(input, null, 2);
}

/* An open step shows its input, a command as Code mode's shell step shows
   it and a file's text as a Write sent it, and its output. An otel-only
   step has nothing to open. */
function stepDetail(step: ChatStep): (() => ReactNode) | undefined {
  const hasInput = step.input !== null && step.input !== undefined;
  if (step.nameOnly || (!hasInput && !step.output)) return undefined;
  return () => <div className="code-step__shell">
    {step.command !== null
      ? <pre className="code-step__command"><span aria-hidden="true">$ </span>{step.command}</pre>
      : hasInput && <pre className="code-step__command">{inputText(step.input)}</pre>}
    {step.output && <pre className="code-step__output">{step.output}</pre>}
  </div>;
}

/* The link after a line that sends the reader to the Terminal. It only selects the Terminal section. */
function OpenTerminal({ onOpenTerminal }: { onOpenTerminal: () => void }) {
  const { t } = useTranslation('factory');
  return <Button variant="link" className="factory-chat__open-terminal" onClick={onOpenTerminal}>{t('asks.openTerminal')}</Button>;
}

function Notes({ notes, harness, onOpenTerminal }: { notes: readonly ChatNote[]; harness: HostedHarness; onOpenTerminal?: () => void }) {
  const { t } = useTranslation('factory');
  const keys = NOTE_KEYS[onOpenTerminal ? harness : 'saved'];
  return notes.map(note => <p key={note} className="factory-chat__note">
    {t(keys[note])}{onOpenTerminal && <>{' '}<OpenTerminal onOpenTerminal={onOpenTerminal} /></>}
  </p>);
}

interface ChatEntryProps {
  item: ChatItem;
  harness: HostedHarness;
  terminalMissing?: boolean;
  agentName: string;
  /* The agent, so a session's first line says what it started with. */
  sessionId?: string;
  now: number;
  onOpenTerminal: () => void;
  /* The chat's newest reply, whose actions stay in view. */
  isLastReply: boolean;
}

/* One item of the list. The coordinator's chat draws its session's items with it too. */
export function ChatEntry({ item, harness, agentName, sessionId, now, onOpenTerminal, isLastReply, terminalMissing }: ChatEntryProps) {
  const { t, i18n } = useTranslation('factory');
  const notes = <Notes notes={item.notes} harness={harness} onOpenTerminal={terminalMissing ? undefined : onOpenTerminal} />;
  switch (item.kind) {
    case 'prompt':
      /* The prompt as typed into the terminal, never read as Markdown or
         HTML. The time, and the tray's mark, sit under the bubble rather
         than in UserTurn's footer, which draws inside it. */
      return <div className="factory-chat__prompt" data-seq={item.seq}>
        <UserTurn className="code-user-turn" content={item.text} verbatim turnId={`chat-${item.seq}`} />
        <p className="factory-chat__prompt-foot">
          {item.tray && <><span>{t('agent.chatView.tray')}</span> <span className="factory-chat__prompt-dot" aria-hidden="true">·</span> </>}
          <span title={dateTitle(item.at, i18n.language)}>{dayLabel(item.at, now, i18n.language)}</span>
        </p>
        {notes}
      </div>;
    case 'cowork_line':
      if (item.line === 'start_line') {
        return <SessionStartLine sessionId={sessionId} agentName={agentName} start={{ passage: item.passage ?? null, note: item.text }} text={item.text}
          seq={item.seq}>{notes}</SessionStartLine>;
      }
      return <CoworkLine line={item.line} agentName={agentName} text={item.text} seq={item.seq}>{notes}</CoworkLine>;
    case 'step':
      return <div className="factory-chat__step" data-seq={item.seq}>
        <StepRow className="code-step" icon={TOOL_ICONS[item.tool] ?? 'tool'} verb={item.tool}
          target={item.scope === null ? item.summary : t('agent.chatView.searchIn', { pattern: item.summary, path: item.scope })}
          status={item.success ? 'done' : 'failed'}
          extra={item.subagent ? <span className="factory-chat__subagent">{t('agent.chatView.subagent')}</span> : undefined}
          detail={inDetail(stepDetail(item))} />
        {notes}
      </div>;
    case 'reply':
      return <article className="code-agent-message answer-turn factory-chat__reply" data-seq={item.seq}
        aria-label={t('agent.chatView.reply', { agent: agentName })}>
        <MarkdownContent text={item.text} id={`chat-reply-${item.seq}`} complete animateStreamingWords={false} />
        <div className="factory-chat__reply-foot">
          <p className="factory-chat__time">
            <PartTime kind="done" value={dayLabel(item.at, now, i18n.language)} title={dateTitle(item.at, i18n.language)} />
          </p>
          <TurnActions text={item.text} copyLabel={t('chatView.turn.copyResponse', { ns: 'chat' })} isLast={isLastReply} />
        </div>
        {notes}
      </article>;
    case 'terminal_reply':
      return <div className="factory-chat__line" data-seq={item.seq}>
        <p className="factory-chat__line-text">{t(terminalMissing ? 'agent.chatView.unsavedReply' : 'agent.chatView.terminalReply')}</p>
      </div>;
    case 'compacted':
    case 'conversation':
      return <p className="factory-chat__mark" data-seq={item.seq}>
        <span>{t(item.kind === 'compacted' ? 'agent.chatView.compacted' : 'agent.chatView.newConversation')}</span>
      </p>;
  }
}

/* A step's header over its run of items: "✓ Build plan Done 10:18 AM" for
   a step behind the agent, at the time the next step began or the user
   approved it, and "Code Needs you" for the current one. */
function StepHeader({ step, label, endedAt, current, state, now }: {
  step: string; label: string | null; endedAt: string | null; current: boolean; state: string | null; now: number;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  return <h3 className="factory-chat__step-head" data-current={current || undefined}>
    {current ? <span aria-hidden className="factory-chat__step-dot" /> : <Check aria-hidden size={12} className="factory-chat__step-check" />}
    <span className="factory-chat__step-name">{label ?? t('steps.' + step, { defaultValue: stepWords(step) })}</span>
    {current
      ? state && <span className="factory-chat__step-state">{state}</span>
      : <span className="factory-chat__step-state">{t(workWordKey('done'))}{endedAt !== null && <>{' '}
        <span title={dateTitle(endedAt, i18n.language)}>{stepTimeLabel(endedAt, now, i18n.language)}</span></>}</span>}
  </h3>;
}

/* R14-AgentChat-States' two placeholder turns: each one's prompt bar and
   reply lines, as widths of the column. */
const PLACEHOLDER_TURNS: readonly { readonly prompt: string; readonly lines: readonly string[] }[] = [
  { prompt: '46%', lines: ['84%', '38%'] },
  { prompt: '34%', lines: ['62%', '84%'] },
];

/* Placeholder turns while the first read runs. */
function Placeholders() {
  const { t } = useTranslation('factory');
  return <div className="factory-chat__placeholders chat-column" role="status" aria-busy="true">
    <span className="sr-only">{t('agent.chatView.loading')}</span>
    {PLACEHOLDER_TURNS.map(({ prompt, lines }) => <div key={prompt} className="factory-chat__placeholder" aria-hidden="true">
      <div className="factory-chat__bar factory-chat__bar--prompt collection-shimmer" style={{ width: prompt }} />
      {lines.map((width, line) => <div key={line} className="factory-chat__bar collection-shimmer" style={{ width }} />)}
    </div>)}
  </div>;
}

export function HostedAgentChat({
  sessionId, harness, agentName, watchLevel, watchCause, terminalPrompt, trustWait, recordsDeleted, store, active, onOpenTerminal, footer,
  definitions, approvedStops, stepState = null, stopState = stepState, outlineRail = true, draftSlot, terminalMissing,
}: HostedAgentChatProps) {
  const { t, i18n } = useTranslation('factory');
  /* The Project whose trust question Answer opened, which stays open
     whatever the notice does meanwhile. */
  const [answering, setAnswering] = useState<string | null>(null);
  const history = useSessionEvents(sessionId, { active, recordsDeleted, store });
  const { items, outline, groups } = useMemo(() => chatModel(history.events, harness), [history.events, harness]);
  const lastReply = useMemo(() => items.filter(item => item.kind === 'reply').at(-1), [items]);
  const now = useNow();
  const stick = useStickToBottom();
  const { follow, pause } = stick;
  const lastSeq = history.events.at(-1)?.seq ?? 0;
  useEffect(() => { follow(); }, [lastSeq, follow]);
  /* A prompt waiting in the Terminal says what to do, where the degraded
     line would say only what Cowork can't see while it waits. */
  const degraded = !terminalMissing && terminalPrompt === null ? degradedLine(t, harness, watchLevel, watchCause) : null;
  /* A failed read with history held keeps the history, as of its last sync. */
  const staleAt = history.error && history.loaded ? history.syncedAt : null;
  const empty = !items.some(item => item.kind !== 'conversation');
  /* Until Claude Code's first prompt, its folder trust question may wait in
     the Terminal, which no ask or event shows. */
  const trustHint = !terminalMissing && harness === 'claude_code' && terminalPrompt === null && !history.events.some(event => event.kind === 'turn.started');
  /* The rail shows with the loaded history only, and only once it holds a
     prompt. A missing route reads as not loaded. */
  const railShown = outlineRail && history.loaded && outline.length > 0;
  const entry = (item: ChatItem) =>
    <ChatEntry key={item.seq} item={item} harness={harness} agentName={agentName} sessionId={sessionId} now={now} terminalMissing={terminalMissing}
      onOpenTerminal={onOpenTerminal} isLastReply={item === lastReply} />;
  let body: ReactNode;
  if (history.unavailable) {
    body = <p className="factory-agent-tab__empty">{t('workspace.rowNotOnBuild', { label: t('agent.chat') })}</p>;
  } else if (history.error && !history.loaded) {
    body = <div className="chat-column factory-chat__failed">
      <Alert role="alert" variant="danger" actions={<Button size="sm" onClick={history.retry}>{t('launch.retry')}</Button>}>
        {t('agent.chatView.loadFailed')}
      </Alert>
    </div>;
  } else if (!history.loaded) {
    body = <Placeholders />;
  } else {
    /* An empty session shows its line alone, with no divider above it, as R14-AgentChat-States draws it. */
    body = empty ? <p className="factory-chat__empty">
      {t(terminalMissing ? 'agent.chatView.emptySaved' : 'agent.chatView.empty')}
      {trustHint && <>{' '}{t('agent.chatView.trustQuestion')}{' '}<OpenTerminal onOpenTerminal={onOpenTerminal} /></>}
    </p> : groups.map((group, index) => group.step === null
      ? <Fragment key={group.seq}>{group.items.map(entry)}</Fragment>
      /* The run holds its header, so the header sticks only while the run is in view. */
      : <section key={group.seq} className="factory-chat__group">
        <StepHeader step={group.step} label={declaredLabel(definitions, group.step)} endedAt={group.endedAt ?? approvedStops?.get(group.step) ?? null}
          current={index === groups.length - 1 && !approvedStops?.has(group.step)}
          state={isDeclaredStop({ stage_steps: definitions }, group.step) ? stopState : stepState} now={now} />
        {/* The run's first item is the report that opened it, which the header stands for. */}
        {group.items.slice(1).map(entry)}
      </section>);
  }
  /* Keep the same slot as the first history arrives. A card may already
     hold a revision note or be waiting for an answer to finish sending. */
  if (draftSlot || (history.loaded && !history.unavailable)) {
    body = <ChatScroller stick={stick} minimap={false} className="code-timeline scroll-clean" contentClassName="code-timeline__inner chat-column"
      end={draftSlot && <div ref={draftSlot} className="factory-chat__drafts" />}>
      {body}
    </ChatScroller>;
  }
  return <section className="factory-agent factory-chat factory-hosted-chat code-page">
    <div className="factory-hosted-chat__main">
      {((!terminalMissing && terminalPrompt !== null) || degraded || staleAt !== null) && <div className="factory-hosted-chat__notices chat-column">
        {!terminalMissing && terminalPrompt !== null && <p role="status" className="factory-hosted-chat__degraded">
          <span className="text-warning-text">{terminalPrompt}</span>{' '}
          {trustWait && <><Button variant="link" className="factory-chat__open-terminal" onClick={() => setAnswering(trustWait.projectId)}
            aria-label={trustAnswerLabel(t, trustWait.folder, agentName)}>{t('claudeTrust.row.answer')}</Button>{' '}</>}
          <OpenTerminal onOpenTerminal={onOpenTerminal} />
        </p>}
        {degraded && <p role="status" className="factory-hosted-chat__degraded">{degraded}</p>}
        {staleAt !== null && <StaleBar>{t('agent.chatView.reconnecting', { time: clockTime(new Date(staleAt).toISOString(), i18n.language) })}</StaleBar>}
      </div>}
      {body}
      {footer}
    </div>
    {railShown && <ChatOutline outline={outline} agentName={agentName} scrollRef={stick.scrollRef} release={pause} />}
    {answering !== null && <ClaudeTrustWaitQuestion projectId={answering} sessionId={sessionId} agentName={agentName}
      onClose={() => setAnswering(null)} />}
  </section>;
}
