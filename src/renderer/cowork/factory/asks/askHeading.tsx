/*
 * The words at the top of an ask's card: its summary, a hand-off's "Start
 * Review?", the question the card asks, and End agent's question on an
 * agent's request to end. The Inbox's Needs you row shows the card's first
 * heading under its title, from the same functions, so the row and the card
 * always read alike.
 */
import { Fragment, type ReactNode } from 'react';
import { CODEX_QUESTION_TOOL } from '../../../../shared/factory-contract';
import { currentLocale } from '../../../lib/i18n';
import { agentTitle } from '../agents/agentsLabels';
import type { InboxAgent } from '../inbox/inboxModel';
import type { Translate } from '../inbox/inboxLabels';
import { isAntonAsk, isCodexTabQuestion, type FactoryAsk } from './types';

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
  /* The question the card asks: the grant's, Approve plan's while the plan
     shows, or Anton's, else the summary. */
  question: ReactNode;
}

/**
 * The words at the top of `ask`'s card. Each comes from the ask alone, so
 * the Inbox row that repeats the card's first heading (`next`, else
 * `question`) reads what the card shows.
 */
export function askHeadings(ask: FactoryAsk, t: Translate): AskHeadings {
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
  const proposed = handoff?.kind === 'next' ? ask.proposal : null;
  return {
    ended, summary, asked, anton, grant,
    next: proposed ? t('handoff.startNext', { agent: writer(proposed.flow_agent) }) : null,
    question: grant || (handoff && showsPlan(ask) ? t('handoff.approvePlanQuestion', { agent: writer(handoff.flow_agent) }) : anton ?? summary),
  };
}

/* What a request to end an agent reads of the agent's row to name it. */
export type SessionCloseAgent = Pick<InboxAgent, 'name' | 'flow_agent'>;

/* The agent a request to end names: by its kind when the caller knows its
   row, else by the ask's agent_name. */
export function sessionCloseName(t: Translate, ask: FactoryAsk, agent: SessionCloseAgent | undefined): string {
  return agent ? agentTitle(t, agent) : ask.agent_name ?? '';
}

/* End agent's question on an agent's request to end, "End Build?". */
export function sessionCloseTitle(t: Translate, ask: FactoryAsk, agent: SessionCloseAgent | undefined): string {
  return t('end.title', { ns: 'factoryAgents', name: sessionCloseName(t, ask, agent) });
}

/**
 * The first heading of `ask`'s card: End agent's question on a request to end
 * an agent (SessionCloseCard), else "Start Review?" over a proposed next
 * agent, else the question (FactoryAskCard). FactoryAskCards picks the card by
 * the same kind, so a kind that gets its own card changes both.
 */
export function askCardHeading(ask: FactoryAsk, agent: SessionCloseAgent | undefined, t: Translate): ReactNode {
  if (ask.kind === 'session_close') return sessionCloseTitle(t, ask, agent);
  const { next, question } = askHeadings(ask, t);
  return next ?? question;
}

/**
 * An open ask's line in End agent's confirm and in the work item's Done or
 * Drop dialog, which list asks from the sidecar's close checks. Those rows
 * carry no harness or source for isCodexTabQuestion, so a Codex tab's Plan
 * mode question is told by its summary there, the name of the tool Codex
 * asks it with (CODEX_QUESTION_TOOL), and reads as its card does. `kind` is
 * absent on the Done dialog's rows.
 */
export function closeCheckAskLine(ask: { kind?: string; summary: string }, t: Translate): string {
  return ask.summary === CODEX_QUESTION_TOOL && (ask.kind === undefined || ask.kind === 'question')
    ? t('asks.codexTabQuestion', { ns: 'factory' }) : ask.summary;
}

/* A summary's `TLDR;` line, the way agents open a hand-off. The label ends
   where a letter or digit can't follow it, so "TLDRs" is a word, not a label. */
const TLDR_LINE = /^(?:[*_]{1,2})?TLDR(?![a-z0-9])(?:[*_]{1,2})?[;:]?(?:[*_]{1,2})?\s*/i;
/* Inline Markdown a one-line row reads as plain text: links keep their
   words, emphasis loses its marks, and a heading or list loses its marker. */
const LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const EMPHASIS = /(\*\*|\*|~~)(?=\S)([^\n]*?\S)\1/g;
/* Underscores mark emphasis only at a word's edge, so snake_case keeps them. */
const UNDERSCORE_EMPHASIS = /(?<!\w)(__|_)(?=\S)([^\n]*?\S)\1(?!\w)/g;
const BLOCK_MARK = /^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/;

/**
 * What a row says an ask asks, in one line: the summary's `TLDR;` line
 * without its label, else its first line that holds words, as plain text
 * with each `code` span kept apart, so the row draws it as code.
 */
export function oneLineParts(text: string): { text: string; code: boolean }[] {
  const lines = text.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean);
  const tldr = lines.find(line => TLDR_LINE.test(line));
  const line = (tldr ? tldr.replace(TLDR_LINE, '') : lines[0] ?? '').replace(BLOCK_MARK, '');
  return line.split(/(`[^`]+`)/).filter(Boolean).map(part => part.startsWith('`') && part.endsWith('`') && part.length > 1
    ? { text: part.slice(1, -1), code: true }
    : { text: part.replace(LINK, '$1').replace(EMPHASIS, '$2').replace(UNDERSCORE_EMPHASIS, '$2'), code: false });
}

/** The one line as nodes, each `code` span as code. */
export function oneLine(text: string): ReactNode {
  return oneLineParts(text).map((part, index) => part.code ? <code key={index}>{part.text}</code> : <Fragment key={index}>{part.text}</Fragment>);
}

/** The one line as plain text, for a title or an accessible name. */
export function oneLineText(text: string): string {
  return oneLineParts(text).map(part => part.text).join('');
}
