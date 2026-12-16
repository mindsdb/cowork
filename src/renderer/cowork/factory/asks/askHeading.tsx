/*
 * The words at the top of an ask's card: its summary, a hand-off's "Start
 * Review?", the question the card asks, and End agent's question on an
 * agent's request to end. The Inbox's Needs you row shows the card's first
 * heading under its title, from the same functions, so the row and the card
 * always read alike.
 */
import { Fragment, type ReactNode } from 'react';
import { CLAUDE_QUESTION_TOOL, CODEX_QUESTION_TOOL, type DraftPr } from '../../../../shared/factory-contract';
import { claudeQuestionHeading } from '../../../../shared/factory-notifications';
import { currentLocale } from '../../../lib/i18n';
import { agentStep, plansAFix, writesCode } from '../../../../shared/factory-worktree';
import { agentTitle } from '../agents/agentsLabels';
import type { InboxAgent, InboxEntry } from '../inbox/inboxModel';
import type { Translate } from '../inbox/inboxLabels';
import { isAntonAsk, isCodexTabQuestion, isDraftPrAsk, isHookPlan, isHookQuestion, type FactoryAsk } from './types';

function usableDetails(values: string[]) {
  return values.length > 0 && values.every(value => value.trim() && !value.includes('[redacted]') && !value.includes('[truncated]'));
}

// Mirror the sidecar's actionable_grant when rendering a cached or
// mixed-version snapshot. The broker independently checks the stored grant.
function hasGrantDetails(grant: FactoryAsk['grant']) {
  if (!grant) return false;
  switch (grant.type) {
    case 'command': return usableDetails([grant.command ?? '']);
    case 'file_write': return usableDetails(grant.paths);
    case 'network': return usableDetails(grant.hosts);
    case 'mcp_tool':
    case 'other': return usableDetails([grant.tool_name ?? ''])
      && usableDetails([...(grant.command ? [grant.command] : []), ...grant.paths, ...grant.hosts]);
    default: return false;
  }
}

/* An open ask that only the agent's own tab answers: a permission whose grant
   lacks the details to show, a secret, or one the sidecar takes only there. */
export function askTabOnly(ask: FactoryAsk): boolean {
  const completeGrant = ask.kind !== 'permission' || hasGrantDetails(ask.grant);
  return ask.state === 'open'
    && (!completeGrant || ask.secret || (ask.answerable_in.includes('tab') && !ask.answerable_in.includes('inbox')));
}

/* A plan card asks the question Approve plan answers and shows the plan
   under it, unless only the agent's tab takes the answer. */
export function showsPlan(ask: FactoryAsk): boolean {
  return ask.handoff?.kind === 'plan' && ask.kind === 'plan_review' && !askTabOnly(ask) && !ask.secret;
}

/* Stands in for a value in a translated question, so the value renders as
   code wherever the locale puts it. */
const SLOT = /\uE000(\w+)\uE000/;
const slot = (name: string) => `\uE000${name}\uE000`;

/* A translated sentence with each named slot drawn as the given node. */
function withSlots(text: string, nodes: Record<string, ReactNode>): ReactNode {
  return text.split(SLOT).map((part, index) => index % 2
    ? <Fragment key={index}>{nodes[part]}</Fragment> : part);
}

/* Each value as code, joined the way the locale joins a list. */
function codeList(values: string[]): ReactNode {
  return new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).formatToParts(values).map((part, index) =>
    part.type === 'element' ? <code key={index}>{part.value}</code> : part.value);
}

type Grant = NonNullable<FactoryAsk['grant']>;

/* A permission ask's question, built from what its grant allows, since a
   Claude Code ask's summary is only its tool's name. Null when the grant
   names nothing to ask about. */
function grantQuestion(grant: Grant, t: Translate): ReactNode {
  const values = (grant.type === 'command' ? [grant.command]
    : grant.type === 'file_write' ? grant.paths
      : grant.type === 'network' ? grant.hosts
        : [grant.command, ...grant.paths, ...grant.hosts]).filter((value): value is string => Boolean(value));
  const tool = grant.tool_name ? <code>{grant.tool_name}</code> : null;
  if (grant.type === 'mcp_tool' || grant.type === 'other') {
    if (!tool) return null;
    return values.length
      ? withSlots(t('asks.grantQuestion.toolOn', { tool: slot('tool'), values: slot('values') }), { tool, values: codeList(values) })
      : withSlots(t('asks.grantQuestion.tool', { tool: slot('tool') }), { tool });
  }
  if (!values.length) return null;
  return withSlots(t('asks.grantQuestion.' + grant.type, { values: slot('values') }), { values: codeList(values) });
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
  /* The question the card asks: the grant's, a draft PR's, Approve plan's
     while the plan shows or on a Claude Code agent's own plan, Anton's, a
     Claude Code agent's own question, else the summary. A hand-off's
     summary of more than one line asks its one line (oneLine), as its row
     does, and `handoffText` holds what the card draws under it. */
  question: ReactNode;
  /* What the card draws as Markdown under the question of a hand-off whose
     summary holds more than one line, such as the draft Start work submits
     for sign-off: the summary, without its first line when the question
     says that line (textUnderOneLine), so the card says it once. Null when
     the question says all of the summary, on an ask whose question isn't
     its summary, and on a summary whose one line holds no words, which
     stays the question. Null too on an ask that carries a proposal: its
     card asks the one line alone, so its Start box stays right under the
     question, and `handoffFold` holds the same text. */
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
  const anton = isAntonAsk(ask) && asked ? t(ask.state === 'open' ? 'asks.anton.asks' : 'asks.anton.asked', { question: asked }) : null;
  const grant = ask.kind === 'permission' && ask.grant ? grantQuestion(ask.grant, t) : null;
  const draftPr = isDraftPrAsk(ask) ? draftPrQuestion(ask.draft_pr, t) : null;
  const proposed = handoff?.kind === 'next' ? ask.proposal : null;
  const linear = ask.linear_write;
  const question = (linear && t('asks.linear.heading.' + linear.kind)) || grant || draftPr
    || (handoff && showsPlan(ask) ? t('handoff.approvePlanQuestion', { agent: writer(handoff.flow_agent) })
      : isHookPlan(ask) ? hookPlanWords(t, agent).question : anton ?? hookQuestionHeading(ask, t) ?? summary);
  /* A hand-off that asks its summary, in more lines than one, asks its one line. */
  const named = Boolean(handoff) && question === summary && wordLines(summary).length > 1 && oneLineText(summary) !== '';
  const under = named ? textUnderOneLine(summary) : '';
  const shownUnder = under.trim() ? under : null;
  return {
    ended, summary, asked, anton, grant,
    next: proposed ? t('handoff.startNext', { agent: writer(proposed.flow_agent) }) : null,
    question: named ? oneLine(summary) : question,
    handoffText: ask.proposal ? null : shownUnder,
    handoffFold: ask.proposal ? shownUnder : null,
  };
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
  if (isHookPlan(ask)) return hookPlanWords(t, agent).ready;
  const { next, question } = askHeadings(ask, t, agent);
  return next ?? question;
}

/* An open ask as End agent's confirm and the work item's Done dialog list
   it. `kind` is absent on the Done dialog's rows. */
export interface CloseCheckAskRow {
  kind?: string;
  summary: string;
  draft_pr?: DraftPr;
  question_texts?: string[];
}

/**
 * An open ask's line in End agent's confirm and in the work item's Done
 * dialog, which list asks from the sidecar's close checks. The Drop dialog
 * lists none, since the sidecar's Drop check names no ask (_findings in
 * cowork-server's cowork/factory/work_item_lifecycle.py). A draft PR ask
 * reads its question (draftPrQuestion), as its card does. A Claude Code
 * agent's own question reads its `question_texts` as its card does
 * (claudeQuestionHeading). Those rows carry no harness or source for
 * isHookQuestion or isCodexTabQuestion, so a question without texts is told
 * by its summary, the name of the tool its agent asks it with: a Claude Code
 * one (CLAUDE_QUESTION_TOOL) says it asks in its Terminal, and a Codex tab's
 * Plan mode question (CODEX_QUESTION_TOOL) reads as its card does. Any other
 * ask reads its summary's one line (oneLine), as its row does, so a draft
 * of many lines takes one line of the list. A summary whose one line holds
 * nothing stays as written, so an empty one lets the Done dialog fall back
 * to the ask's id.
 */
export function closeCheckAskLine(ask: CloseCheckAskRow, t: Translate): ReactNode {
  if (ask.draft_pr) return draftPrQuestion(ask.draft_pr, t);
  if (ask.question_texts) return claudeQuestionHeading(ask.question_texts, t);
  const summaryLine = oneLineText(ask.summary) ? oneLine(ask.summary) : ask.summary;
  if (ask.kind !== undefined && ask.kind !== 'question') return summaryLine;
  if (ask.summary === CLAUDE_QUESTION_TOOL) return claudeQuestionHeading([], t);
  return ask.summary === CODEX_QUESTION_TOOL ? t('asks.codexTabQuestion', { ns: 'factory' }) : summaryLine;
}

/* A summary's `TLDR;` line, the way agents open a hand-off. The label ends
   where a letter or digit can't follow it, so "TLDRs" is a word, not a label. */
const TLDR_LINE = /^(?:[*_]{1,2})?TLDR(?![a-z0-9])(?:[*_]{1,2})?[;:]?(?:[*_]{1,2})?\s*/i;
/* Inline Markdown a one-line row reads as plain text: links keep their
   words, emphasis loses its marks, and a heading or list loses its marker.
   A strike keeps its tildes, so struck words never read as kept ones. */
const LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const EMPHASIS = /(\*\*|\*)(?=\S)([^\n]*?\S)\1/g;
/* Underscores mark emphasis only at a word's edge, so snake_case keeps them. */
const UNDERSCORE_EMPHASIS = /(?<!\w)(__|_)(?=\S)([^\n]*?\S)\1(?!\w)/g;
const BLOCK_MARK = /^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/;

const LINE_END = /\r\n|\r|\n/;
/* A trimmed line that stays in the text under the one line that says it: a
   quote or a list item, which its mark draws, and a line that opens a code
   fence, a math block or an HTML block, draws a rule or holds a table's |,
   each of which loses its shape without it. */
const KEEPS_ITS_LINE = /^(?:>|[-*+]\s|\d+[.)]\s|`{3,}|~{3,}|\$\$|(?:-{3,}|\*{3,}|_{3,})\s*$|<|.*\|)/;
/* What the one line draws as plain text and the card can't lose: a link or
   an image, inline, by reference or as an autolink, whose address or link
   the one line leaves out, and struck words, whose strike it doesn't draw.
   Not global, so `test` keeps no place. */
const KEEPS_ITS_MARKS = /\[[^\]]*\]|<[a-z][a-z0-9+.-]*:|\b(?:https?:\/\/|www\.)|~.*~/i;
/* A row of = or -, which draws the line of text right over it as a heading. */
const HEADING_UNDERLINE = /^\s{0,3}(?:=+|-+)\s*$/;
/* A letter or a digit, which a line needs to name the text. */
const WORD = /[\p{L}\p{N}]/u;

/* The lines of `text` that hold words, each trimmed. */
function wordLines(text: string): string[] {
  return text.split(LINE_END).map(line => line.trim()).filter(Boolean);
}

/**
 * What a row says an ask asks, in one line: the summary's `TLDR;` line
 * without its label, where words follow the label, else its first line that
 * holds a letter or a digit past any such label, so neither a label alone,
 * a rule nor a math block's `$$` names it, else its first line. It is plain
 * text without a `TLDR;` label, with each `code` span kept apart, so the row
 * draws it as code.
 */
export function oneLineParts(text: string): { text: string; code: boolean }[] {
  const lines = wordLines(text);
  const named = (line: string) => WORD.test(line.replace(TLDR_LINE, ''));
  const tldr = lines.find(line => TLDR_LINE.test(line) && named(line));
  const line = (tldr ?? lines.find(named) ?? lines[0] ?? '').replace(TLDR_LINE, '').replace(BLOCK_MARK, '');
  return line.split(/(`[^`]+`)/).filter(Boolean).map(part => part.startsWith('`') && part.endsWith('`') && part.length > 1
    ? { text: part.slice(1, -1), code: true }
    : { text: part.replace(LINK, '$1').replace(EMPHASIS, '$2').replace(UNDERSCORE_EMPHASIS, '$2'), code: false });
}

/* The text a card draws under the one line that names `text` (oneLine): all
   of `text`, without its first line that holds words when the one line says
   that line, so the card says it once. A heading's line goes and so does a
   paragraph's first line, each with any `TLDR;` label, and a row of = or -
   right under the line goes with it. A `TLDR;` label alone on the lines
   above it goes too. Every line stays when a later `TLDR;` line or a later
   line with words names the text, when the first line keeps its place
   (KEEPS_ITS_LINE), and when it holds what the one line drops
   (KEEPS_ITS_MARKS). */
function textUnderOneLine(text: string): string {
  const lines = text.split(LINE_END);
  const at = lines.findIndex(line => line.trim() && line.trim().replace(TLDR_LINE, ''));
  const first = (lines[at] ?? '').trim();
  if (KEEPS_ITS_LINE.test(first) || KEEPS_ITS_MARKS.test(first) || oneLineText(first) !== oneLineText(text)) return text;
  return lines.slice(at + (HEADING_UNDERLINE.test(lines[at + 1] ?? '') ? 2 : 1)).join('\n');
}

/** The one line as nodes, each `code` span as code. */
export function oneLine(text: string): ReactNode {
  return oneLineParts(text).map((part, index) => part.code ? <code key={index}>{part.text}</code> : <Fragment key={index}>{part.text}</Fragment>);
}

/** The one line as plain text, for a title or an accessible name. */
export function oneLineText(text: string): string {
  return oneLineParts(text).map(part => part.text).join('');
}
