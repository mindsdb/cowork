/*
 * The words at the top of an ask's card: its summary, a hand-off's "Start
 * Review?", the question the card asks, and End agent's question on an
 * agent's request to end. The Inbox's Needs you row shows the card's first
 * heading under its title, from the same functions, so the row and the card
 * always read alike.
 */
import { Fragment, isValidElement, type ReactNode } from 'react';
import { CLAUDE_QUESTION_TOOL, CODEX_QUESTION_TOOL, type DraftPr, type LinearWriteKind } from '../../../../shared/factory-contract';
import { claudeQuestionHeading } from '../../../../shared/factory-notifications';
import { approvalLine, approvalParts, isLongText, oneLineParts, shortText, textUnderOneLine } from '../../../../shared/factory-one-line';
import { currentLocale } from '../../../lib/i18n';
import { agentStep, plansAFix, writesCode } from '../../../../shared/factory-worktree';
import { agentTitle } from '../agents/agentsLabels';
import type { InboxAgent, InboxEntry } from '../inbox/inboxModel';
import type { Translate } from '../inbox/inboxLabels';
import { isAntonApproval, isAntonAsk, isCodexTabQuestion, isDraftPrAsk, isHookPlan, isHookQuestion, isRepositoryAddAsk, type FactoryAsk, type KeptShown, type RepositoryAddAsk } from './types';

function usableDetails(values: string[]) {
  return values.length > 0 && values.every(value => value.trim() && !value.includes('[redacted]') && !value.includes('[truncated]'));
}

// Mirror the sidecar's actionable_grant when rendering a cached or
// mixed-version snapshot. The broker independently checks the stored grant.
// A tool's grant names at least one argument or path, so one that left them
// out never reads as the whole call.
function hasGrantDetails(grant: FactoryAsk['grant']) {
  if (!grant || grant.withheld) return false;
  switch (grant.type) {
    case 'command': return usableDetails([grant.command ?? '']);
    case 'file_write': return usableDetails(grant.paths);
    case 'network': return usableDetails(grant.hosts);
    default: return usableDetails([grant.tool_name ?? '']) && (grant.arguments.length > 0 || usableDetails(grant.paths));
  }
}

/* An open ask that only the agent's own tab answers: a permission whose grant
   lacks the details to show, a secret, or one the sidecar takes only there. */
export function askTabOnly(ask: FactoryAsk): boolean {
  const completeGrant = ask.kind !== 'permission' || hasGrantDetails(ask.grant);
  return ask.state === 'open'
    && (!completeGrant || ask.secret || (ask.answerable_in.includes('tab') && !ask.answerable_in.includes('inbox')));
}

/* A hand-off's plan shows its text, a secret one's aside, whoever takes the
   answer. */
export function showsPlan(ask: FactoryAsk): boolean {
  return ask.handoff?.kind === 'plan' && ask.kind === 'plan_review' && !ask.secret;
}

/* Stands in for a value in a translated question, so the value renders as
   code wherever the locale puts it. */
const SLOT = /\uE000(\w+)\uE000/;
export const slot = (name: string) => `\uE000${name}\uE000`;

/* A translated sentence with each named slot drawn as the given node. */
export function withSlots(text: string, nodes: Record<string, ReactNode>): ReactNode {
  return text.split(SLOT).map((part, index) => index % 2
    ? <Fragment key={index}>{nodes[part]}</Fragment> : part);
}

/* Each value as code, joined the way the locale joins a list. */
function codeList(values: string[]): ReactNode {
  return new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).formatToParts(values).map((part, index) =>
    part.type === 'element' ? <code key={index}>{part.value}</code> : part.value);
}

type Grant = NonNullable<FactoryAsk['grant']>;

/** A path in two parts, for a line that may cut it: the head, which gives
 * way first, and the tail, which stays in view. */
export interface PathParts {
  head: string;
  tail: string;
}

/* A path's separators: Claude Code names a file on Windows with either.
   split and matchAll each copy the expression, so its lastIndex stays 0. */
const PATH_SEPARATOR = /[\\/]/g;
const TRAILING_SEPARATORS = /[\\/]+$/;

/**
 * Splits `path` where a row that cuts it still tells it apart from `others`,
 * the paths its agent's other open asks name. The tail is the shortest run of
 * the path's last segments, at least its file name, that none of `others`
 * ends with, so the rows of `/Users/x/.claude/skills/alpha/SKILL.md` and
 * `/Users/x/.claude/skills/beta/SKILL.md` keep `alpha/SKILL.md` and
 * `beta/SKILL.md` in view. No run tells two asks on the same path apart, so
 * the same path among `others` counts for nothing. Where one of `others`
 * ends with the whole of `path`, the tail is the file name.
 */
export function pathParts(path: string, others: readonly string[]): PathParts {
  const segments = (value: string) => value.replace(TRAILING_SEPARATORS, '').split(PATH_SEPARATOR);
  const own = segments(path);
  const theirs = others.filter(other => other !== path).map(segments);
  /* Where each of the path's segments starts in it. A separator at the
     path's end adds a start past the last segment's, which nothing reads. */
  const starts = [0, ...[...path.matchAll(PATH_SEPARATOR)].map(separator => separator.index + 1)];
  const endsLikeOwn = (other: readonly string[], count: number) => other.length >= count
    && own.slice(-count).every((segment, index) => segment === other[other.length - count + index]);
  /* The fewest last segments that no other path ends with, else one. */
  const told = own.findIndex((_, index) => !theirs.some(other => endsLikeOwn(other, index + 1)));
  const count = told === -1 ? 1 : told + 1;
  const start = starts[own.length - count];
  return { head: path.slice(0, start), tail: path.slice(start) };
}

/* A path as code in its two parts (pathParts), which a row's line draws so
   that a cut takes the head first, with …, and the tail only in a row too
   narrow for the tail itself (ask-cards.css). The head's words sit in a box
   of their own, which hides what the head has no room for. */
function partedPath({ head, tail }: PathParts): ReactNode {
  return <code className="factory-ask-path">
    {head && <span className="factory-ask-path__head"><span>{head}</span></span>}
    <span className="factory-ask-path__tail"><span>{tail}</span></span>
  </code>;
}

/* A translated sentence around a path in parts (partedPath), which takes
   its `values` slot. The words after the path, "?" in English and more in
   other languages, sit in one element, so a row's line cuts them before it
   cuts the path's tail (ask-cards.css). */
function withPath(text: string, nodes: Record<string, ReactNode>): ReactNode {
  const pathEnd = text.indexOf(slot('values')) + slot('values').length;
  const after = text.slice(pathEnd);
  return <>
    {withSlots(text.slice(0, pathEnd), nodes)}
    {after && <span className="factory-ask-after-path">{withSlots(after, nodes)}</span>}
  </>;
}

/* What a grant's question names, by its type: its command, its paths or
   its hosts, and all of them for a tool's. */
function grantValues(grant: Grant): string[] {
  return (grant.type === 'command' ? [grant.command]
    : grant.type === 'file_write' ? grant.paths
      : grant.type === 'network' ? grant.hosts
        : [grant.command, ...grant.paths, ...grant.hosts]).filter((value): value is string => Boolean(value));
}

/** The path a grant's question names, where it names one path and nothing
 * else. A row's line draws that path in two parts (grantQuestion), and the
 * line's words in one run then name the row (AskRow's label). Null for any
 * other grant, a hidden command's included. */
export function lonePath(grant: Grant): string | null {
  if (grant.withheld) return null;
  const values = grantValues(grant);
  const [path] = grant.paths;
  return values.length === 1 && grant.paths.length === 1 && values[0] === path ? path : null;
}

/**
 * A permission ask's question, built from what its grant allows, since a
 * Claude Code ask's summary is only its tool's name. Null when the grant
 * names nothing to ask about. A row passes `others`, the paths its agent's
 * other open asks name, and a grant whose one value is a path (lonePath)
 * then draws it in two parts (pathParts).
 */
export function grantQuestion(grant: Grant, t: Translate, others?: readonly string[]): ReactNode {
  /* A hidden command asks about the program it runs, which the line under it
     names with the reason the rest is hidden. */
  if (grant.withheld) {
    return grant.program
      ? withSlots(t('asks.grantQuestion.command', { values: slot('values') }), { values: <code>{grant.program}</code> }) : null;
  }
  const values = grantValues(grant);
  const path = lonePath(grant);
  const parted = others !== undefined && path !== null;
  const shown = parted ? partedPath(pathParts(path, others)) : codeList(values);
  const sentence = parted ? withPath : withSlots;
  const tool = grant.tool_name ? <code>{grant.tool_name}</code> : null;
  if (grant.type === 'mcp_tool' || grant.type === 'other') {
    if (!tool) return null;
    return values.length
      ? sentence(t('asks.grantQuestion.toolOn', { tool: slot('tool'), values: slot('values') }), { tool, values: shown })
      : withSlots(t('asks.grantQuestion.tool', { tool: slot('tool') }), { tool });
  }
  if (!values.length) return null;
  return sentence(t('asks.grantQuestion.' + grant.type, { values: slot('values') }), { values: shown });
}

/* A draft PR ask's question, built from the push and PR its Allow once runs,
   with the branch as code, as the D-DraftPR board draws it. The card, its
   History row, the work item's close dialog and End agent's confirm all ask
   it in the window's language, since the sidecar's summary holds the same
   question in English only. */
export function draftPrQuestion(draft: DraftPr, t: Translate): ReactNode {
  return withSlots(t('asks.draftPr.question', { ns: 'factory', head: slot('head'), repo: draft.repo, base: draft.base }),
    { head: <code>{draft.head}</code> });
}

/* The same question as plain text, for a title. */
export function draftPrQuestionText(draft: DraftPr, t: Translate): string {
  return t('asks.draftPr.question', { ns: 'factory', head: draft.head, repo: draft.repo, base: draft.base });
}

export interface AskHeadings {
  /* "Build ended without a hand-off." on a hand-off whose agent ended; null
     on any other ask. */
  ended: string | null;
  /* The summary, or the ended line in its place. A Codex tab's Plan mode
     question reads "Codex asks a question in its Terminal". */
  summary: string;
  /* What the ask asks in its own words: its summary, else its first
     question's text; null when it has neither. */
  asked: string | null;
  /* An Anton ask's heading, which names Anton and its question: "Anton asks"
     while it is open, and "Anton asked" once it closed, as the board draws a
     closed card's heading in the past tense. */
  anton: string | null;
  /* A permission's question built from its grant, each value as code; null
     when the grant names nothing to ask about. */
  grant: ReactNode;
  /* "Start Review?", over the question, on a hand-off that proposes its
     next agent. */
  next: string | null;
  /* The question the card asks: the grant's, a draft PR's, a repository_add
     ask's "Build asks to add mindshub_frontend", Approve plan's
     while the plan shows or on a Claude Code agent's own plan, Anton's, a
     Claude Code agent's own question, else the summary. A hand-off's or a
     declared stop's summary, or a question, of more than one line asks its
     one line (oneLine), as its row does, and `handoffText` or
     `questionText` holds what the card draws under it. */
  question: ReactNode;
  /* What the card draws as Markdown under a question of more than one line,
     such as the items and choices an agent restates in its ask_user
     question: the text without the line the heading says (textUnderOneLine).
     On a write Anton asks to approve, whose heading is a summary of its own,
     the whole question. Null on a one-line question, and on an ask of any
     other kind. */
  questionText: string | null;
  /* What the card draws as Markdown under the question of a hand-off or a
     declared stop whose summary holds more than one line, such as the draft
     Plan submits for sign-off: the summary, without its first line
     when the question says that line (textUnderOneLine), so the card says it
     once. Null when the question says all of the summary, on an ask whose
     question isn't its summary, and on a summary whose one line holds no
     words, which stays the question. Null too on an ask that carries a
     proposal: its card asks the one line alone, so its Start box stays right
     under the question, and `handoffFold` holds the same text. */
  handoffText: string | null;
  /* What the card of a hand-off that proposes its next agent shows under
     its Start box in a fold, open until the user closes it, when its
     question is the summary's one line: the summary without the line the
     question says (textUnderOneLine), as `handoffText` holds it on a card
     with no proposal. Null on every other ask, so a one-line summary has no
     fold. */
  handoffFold: string | null;
}

/* What a card reads of its agent's row: its kind, which names a request to
   end and a plan's buttons, its picks, whose effort a plan's card shows, and
   the step it is at on its work item (agentStep), which tells Review's fix
   plan from a plan at another step. */
export type AskAgentRow = Pick<InboxAgent, 'name' | 'flow_agent'> & { pick?: InboxAgent['pick']; step?: string | null };

/* What a card reads of `agent`, with the step it is at on the work item of
   `entry` (agentStep, which reads the entry's agents to find the newest one
   of each kind). */
export function askAgentRow(agent: InboxAgent, entry: Pick<InboxEntry, 'item' | 'agents'> | undefined): AskAgentRow {
  return { name: agent.name, flow_agent: agent.flow_agent, pick: agent.pick, step: entry ? agentStep(entry.item, entry.agents, agent) : null };
}

/* The words of a Claude Code agent's own plan (isHookPlan), by the asking
   agent's row. Debug's ExitPlanMode and Review's at their Fix plan steps
   (`plan_fix`, `fix_plan`) read as a fix plan (plansAFix), as their Approve
   fix plan button says; a plan at any other step, or with no step known,
   reads as a plan. Without the row they name no agent. */
export interface HookPlanWords {
  /* "Build's plan is ready": the work item's line, and the Needs you row. */
  ready: string;
  /* "Approve Build's plan?": the full card's question. */
  question: string;
  /* "Approve build plan", "Approve fix plan" or "Approve plan" (approvePlanLabel). */
  approve: string;
}

/* The agents that write code once the user approves their plan (writesCode),
   so their plan card says the effort the build runs at. */
export function buildsAfterPlan(agent: AskAgentRow | undefined): boolean {
  return Boolean(agent && writesCode(agent.flow_agent));
}

/* Approve plan's label, by the plan its agent's step makes: Build's plan
   step makes the build plan, Debug's and Review's Fix plan steps a fix
   plan, and any other plan, or one whose agent is unknown, reads
   as a plan. */
export function approvePlanLabel(t: Translate, flowAgent: string | undefined, step: string | null | undefined): string {
  if (flowAgent === 'build') return t('asks.plan.approveBuild');
  if (flowAgent === 'debug' || (flowAgent && plansAFix(flowAgent, step))) return t('asks.plan.approveFix');
  return t('handoff.approvePlan');
}

export function hookPlanWords(t: Translate, agent: AskAgentRow | undefined): HookPlanWords {
  if (!agent) return { ready: t('asks.plan.readyNoAgent'), question: t('asks.plan.questionNoAgent'), approve: t('handoff.approvePlan') };
  const name = agentTitle(t, agent);
  const fix = plansAFix(agent.flow_agent, agent.step);
  return {
    ready: t(fix ? 'asks.plan.fixReady' : 'asks.plan.ready', { agent: name }),
    question: t(fix ? 'asks.plan.fixQuestion' : 'handoff.approvePlanQuestion', { agent: name }),
    approve: approvePlanLabel(t, agent.flow_agent, agent.step),
  };
}

/* A Claude Code agent's own question names its tool in the summary, so the
   card and its row ask its one question's text, count several, or say it
   asks in its Terminal (claudeQuestionHeading). A form an MCP server asks
   for holds no questions and keeps the summary, which names the server. */
export function hookQuestionHeading(ask: FactoryAsk, t: Translate): string | null {
  if (!isHookQuestion(ask) || (ask.questions.length === 0 && ask.summary !== CLAUDE_QUESTION_TOOL)) return null;
  return claudeQuestionHeading(ask.questions.map(question => question.text), t);
}

/**
 * The words at the top of `ask`'s card. Each comes from the ask alone, so
 * the Inbox row that repeats the card's first heading (`next`, else
 * `question`) reads what the card shows.
 */
export function askHeadings(ask: FactoryAsk, t: Translate, agent?: AskAgentRow): AskHeadings {
  const writer = (flowAgent: string) => t('writers.' + flowAgent, { ns: 'factoryLibrary' });
  const handoff = ask.handoff;
  const ended = handoff?.kind === 'ended' ? t('handoff.ended', { agent: writer(handoff.flow_agent) }) : null;
  /* A Codex tab's Plan mode question carries only its tool's name, so its
     card says the question waits in the Terminal. */
  const own = isCodexTabQuestion(ask) ? t('asks.codexTabQuestion') : ask.summary;
  const summary = ended ?? own;
  const asked = own || ask.questions[0]?.text || null;
  const approval = isAntonAsk(ask) && isAntonApproval(ask);
  const antonWords = asked && isAntonAsk(ask) ? (approval ? approvalLine(asked) : shortText(asked)) : null;
  const anton = antonWords ? t(ask.state === 'open' ? 'asks.anton.asks' : 'asks.anton.asked', { question: antonWords }) : null;
  const grant = ask.kind === 'permission' && ask.grant ? grantQuestion(ask.grant, t) : null;
  const draftPr = isDraftPrAsk(ask) ? draftPrQuestion(ask.draft_pr, t) : null;
  const repositoryAdd = isRepositoryAddAsk(ask) ? repositoryAddQuestion(ask, t, agent) : null;
  const proposed = handoff?.kind === 'next' ? ask.proposal : null;
  /* A question's own words: Anton's, a Claude Code agent's, else the summary. */
  const questionWords = ask.kind === 'question' && !handoff ? (anton ? asked : hookQuestionHeading(ask, t)) ?? summary : null;
  const linear = ask.linear_write;
  const question = (linear && t('asks.linear.heading.' + linear.kind)) || grant || draftPr || repositoryAdd
    || (handoff && showsPlan(ask) && !askTabOnly(ask) ? t('handoff.approvePlanQuestion', { agent: writer(handoff.flow_agent) })
      : isHookPlan(ask) ? hookPlanWords(t, agent).question
        : anton ?? (questionWords !== null ? shortLine(questionWords) : summary));
  /* A hand-off or a declared stop that asks its summary, in more lines than one, asks its one line. */
  const named = (Boolean(handoff) || ask.kind === 'skill_stop') && question === summary && isLongText(summary);
  const shownUnder = named ? textUnderOneLine(summary) : null;
  /* An approval's summary is one line, and its question holds what the write
     sends. An ask that only the agent's own page answers shows it there. */
  const approvalText = approval && !askTabOnly(ask) ? ask.questions[0]?.text : null;
  return {
    ended, summary, asked, anton, grant,
    next: proposed ? t(handoff?.sent_back ? (proposed.flow_agent === 'start_work' ? 'handoff.sentBackDraft' : 'handoff.sentBackWork') : 'handoff.startNext',
      { agent: writer(proposed.flow_agent) }) : null,
    question: named ? oneLine(summary) : question,
    questionText: approvalText && approvalText !== asked ? approvalText
      : questionWords !== null ? textUnderOneLine(questionWords) : null,
    handoffText: ask.proposal ? null : shownUnder,
    handoffFold: ask.proposal ? shownUnder : null,
  };
}

/** A repository_add ask's line, "Build asks to add mindshub_frontend": the
 * agent by its kind when the caller knows its row, else by the ask's
 * agent_name, and the repository by its name in Project settings. */
export function repositoryAddQuestion(ask: RepositoryAddAsk, t: Translate, agent: AskAgentRow | undefined): string {
  const name = ask.repository_add.name;
  const asker = agent ? agentTitle(t, agent) : ask.agent_name;
  return asker ? t('asks.repositoryAdd.asks', { agent: asker, name }) : t('asks.repositoryAdd.asksNoAgent', { name });
}

/* The agent a request to end names: by its kind when the caller knows its
   row, else by the ask's agent_name. */
export function sessionCloseName(t: Translate, ask: FactoryAsk, agent: AskAgentRow | undefined): string {
  return agent ? agentTitle(t, agent) : ask.agent_name ?? '';
}

/* End agent's question on an agent's request to end, "End Build?". */
export function sessionCloseTitle(t: Translate, ask: FactoryAsk, agent: AskAgentRow | undefined): string {
  return t('end.title', { ns: 'factoryAgents', name: sessionCloseName(t, ask, agent) });
}

/**
 * The first heading of `ask`'s card: End agent's question on a request to end
 * an agent (SessionCloseCard), "Build's plan is ready" on a Claude Code
 * agent's own plan, as the work item's line reads, else "Start Review?" over a
 * proposed next agent, else the question (FactoryAskCard). FactoryAskCards
 * picks the card by the same kind, so a kind that gets its own card changes both.
 */
export function askCardHeading(ask: FactoryAsk, agent: AskAgentRow | undefined, t: Translate): ReactNode {
  if (ask.kind === 'session_close') return sessionCloseTitle(t, ask, agent);
  if (ask.kind === 'kept_ask' && ask.kept) return keptHeading(ask.kept.shown, t);
  if (isHookPlan(ask)) return hookPlanWords(t, agent).ready;
  const { next, question } = askHeadings(ask, t, agent);
  return next ?? question;
}

/* An open ask as End agent's confirm and the work item's Done dialog list
   it. The Done check's rows carry no `kind`, so the Done dialog takes it,
   and whether the ask is a write Anton asked to approve, from the Inbox's
   copy of the ask, and leaves both out when there is none. */
export interface CloseCheckAskRow {
  kind?: string;
  approval?: boolean;
  summary: string;
  draft_pr?: DraftPr;
  linear_kind?: LinearWriteKind;
  question_texts?: string[];
}

/**
 * An open ask's line in End agent's confirm and in the work item's Done
 * dialog, which list asks from the sidecar's close checks. The Drop dialog
 * lists none, since the sidecar's Drop check names no ask (_findings in
 * cowork-server's cowork/factory/work_item_lifecycle.py). A draft PR ask
 * reads its question (draftPrQuestion), and a Linear ask its card's heading,
 * as their cards do. A Claude Code
 * agent's own question reads its `question_texts` as its card does
 * (claudeQuestionHeading). Those rows carry no harness or source for
 * isHookQuestion or isCodexTabQuestion, so a question without texts is told
 * by its summary, the name of the tool its agent asks it with: a Claude Code
 * one (CLAUDE_QUESTION_TOOL) says it asks in its Terminal, and a Codex tab's
 * Plan mode question (CODEX_QUESTION_TOOL) reads as its card does. Any other
 * ask reads its summary's one line (oneLine), as its row does, so a draft
 * of many lines takes one line of the list. An approval's summary of one line
 * keeps every character but its backticks, as its heading does
 * (approvalParts), and so does a question's that may be an approval. A
 * summary whose one line holds nothing stays as written, so an empty one lets
 * the Done dialog fall back to the ask's id.
 */
export function closeCheckAskLine(ask: CloseCheckAskRow, t: Translate): ReactNode {
  if (ask.draft_pr) return draftPrQuestion(ask.draft_pr, t);
  if (ask.linear_kind) return t('asks.linear.heading.' + ask.linear_kind, { ns: 'factory' });
  if (ask.question_texts) return shortLine(claudeQuestionHeading(ask.question_texts, t));
  const question = ask.kind === undefined || ask.kind === 'question';
  const parts = question && ask.approval !== false ? approvalParts(ask.summary) : oneLineParts(ask.summary);
  const summaryLine = parts.some(part => part.text) ? lineNodes(parts) : ask.summary;
  if (!question) return summaryLine;
  if (ask.summary === CLAUDE_QUESTION_TOOL) return claudeQuestionHeading([], t);
  return ask.summary === CODEX_QUESTION_TOOL ? t('asks.codexTabQuestion', { ns: 'factory' }) : summaryLine;
}

/** A line's words without their markup, in one run: for its tooltip, and
 * for the name of a row whose line is laid out in parts. */
export function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return '';
}

function lineNodes(parts: ReturnType<typeof oneLineParts>): ReactNode {
  return parts.map((part, index) => part.code ? <code key={index}>{part.text}</code> : <Fragment key={index}>{part.text}</Fragment>);
}

/** The one line as nodes, each `code` span as code. */
export function oneLine(text: string): ReactNode {
  return lineNodes(oneLineParts(text));
}

/** What names `text`: its one line as nodes when the text is long, else the
    text as written (shortText). */
/* A kept card's heading: a lone question's text, the number of questions,
   or what was cut off. */
export function keptHeading(shown: KeptShown, t: Translate): ReactNode {
  if (shown.shows === 'questions') {
    return shown.questions.length === 1 ? shortLine(shown.questions[0].text) : t('asks.questionCount', { count: shown.questions.length });
  }
  return t('asks.kept.heading.' + shown.shows);
}

export function shortLine(text: string): ReactNode {
  return isLongText(text) ? oneLine(text) : text;
}
