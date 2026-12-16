import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { sharedTranslator } from '../../../lib/i18n';
import { ask, DRAFT_PR } from '../inbox/inboxFixtures';
import { closeCheckAskLine, hookPlanWords, hookQuestionHeading } from './askHeading';
import type { AskQuestion, FactoryAsk } from './types';

/* The card's `t` reads the factory namespace, and End agent's confirm passes
   its own, factoryAgents, so each line must name the factory namespace. */
const factory = sharedTranslator('factory');
const agents = sharedTranslator('factoryAgents');

/* A Claude Code agent's own AskUserQuestion, which the Inbox can't answer:
   its multi-select option label holds ", ", so only its tab takes the
   answer, and the sidecar keeps its questions for display. */
const checks: AskQuestion = {
  text: 'Which checks run?', multi_select: true, is_other: false,
  options: [{ label: 'Lint, format', description: null }, { label: 'Unit tests', description: null }],
};
const claudeQuestion = (fields: Partial<FactoryAsk> = {}): FactoryAsk => ask('question-1', {
  kind: 'question', source: 'hook', harness: 'claude_code', summary: 'AskUserQuestion', questions: [checks],
  answerable_in: ['tab'], ...fields,
});

describe("a Claude Code agent's own question's heading", () => {
  it("reads a question only its tab can answer by its text, and by its count when there are several", () => {
    expect(hookQuestionHeading(claudeQuestion(), factory)).toBe('Which checks run?');
    expect(hookQuestionHeading(claudeQuestion({ questions: [checks, { ...checks, text: 'Which branch?' }] }), factory)).toBe('2 questions');
  });

  it('says it asks in its Terminal when its one question has no text, or when it holds no question', () => {
    expect(hookQuestionHeading(claudeQuestion({ questions: [{ ...checks, text: '  ' }] }), factory))
      .toBe('Claude Code asks a question in its Terminal');
    expect(hookQuestionHeading(claudeQuestion({ questions: [] }), factory)).toBe('Claude Code asks a question in its Terminal');
  });

  it("leaves an MCP server's form, and any other ask, on its summary", () => {
    expect(hookQuestionHeading(claudeQuestion({ summary: 'Linear asks for a team', questions: [] }), factory)).toBeNull();
    expect(hookQuestionHeading(claudeQuestion({ harness: 'codex_tab', summary: 'request_user_input', questions: [] }), factory)).toBeNull();
    expect(hookQuestionHeading(claudeQuestion({ source: 'mcp' }), factory)).toBeNull();
  });
});

/* A Claude Code agent's own plan's line, question and Approve button agree
   on whether the plan is a fix plan. */
describe("a Claude Code agent's own plan's words", () => {
  it("read Debug's plan at its Plan the fix step as a fix plan, as its Approve fix plan button does", () => {
    expect(hookPlanWords(factory, { name: 'debug-12', flow_agent: 'debug', step: 'plan_fix' })).toEqual({
      ready: 'Debug’s fix plan is ready', question: 'Approve Debug’s fix plan?', approve: 'Approve fix plan',
    });
  });

  it("read Review's plan as a fix plan at its Fix plan step only, and Build's never", () => {
    expect(hookPlanWords(factory, { name: 'review-12', flow_agent: 'review', step: 'fix_plan' })).toEqual({
      ready: 'Review’s fix plan is ready', question: 'Approve Review’s fix plan?', approve: 'Approve fix plan',
    });
    expect(hookPlanWords(factory, { name: 'review-12', flow_agent: 'review', step: 'push_fixes' })).toEqual({
      ready: 'Review’s plan is ready', question: 'Approve Review’s plan?', approve: 'Approve plan',
    });
    expect(hookPlanWords(factory, { name: 'build-12', flow_agent: 'build', step: 'plan' })).toEqual({
      ready: 'Build’s plan is ready', question: 'Approve Build’s plan?', approve: 'Approve build plan',
    });
  });
});

describe("an open ask's line in End agent's confirm and the Done dialog", () => {
  const line = (row: Parameters<typeof closeCheckAskLine>[0]) => render(<p>{closeCheckAskLine(row, agents)}</p>).container.textContent;

  it("reads a Claude Code agent's own question by its texts, or their count", () => {
    expect(closeCheckAskLine({ kind: 'question', summary: 'AskUserQuestion', question_texts: ['Which checks run?'] }, agents))
      .toBe('Which checks run?');
    expect(closeCheckAskLine({ summary: 'AskUserQuestion', question_texts: ['Which checks run?', 'Which branch?'] }, agents))
      .toBe('2 questions');
    expect(closeCheckAskLine({ summary: 'AskUserQuestion', question_texts: [''] }, agents)).toBe('Claude Code asks a question in its Terminal');
  });

  it('says a Claude Code question without texts asks in its Terminal, on a row with its kind or without one', () => {
    expect(closeCheckAskLine({ kind: 'question', summary: 'AskUserQuestion' }, agents)).toBe('Claude Code asks a question in its Terminal');
    expect(closeCheckAskLine({ summary: 'AskUserQuestion' }, agents)).toBe('Claude Code asks a question in its Terminal');
    expect(closeCheckAskLine({ kind: 'permission', summary: 'AskUserQuestion' }, agents)).toBe('AskUserQuestion');
  });

  it("keeps a draft PR's question, a Codex tab's Plan mode question and any other summary as they read", () => {
    expect(line({ kind: 'reaches_people', summary: 'Push?', draft_pr: DRAFT_PR }))
      .toBe('Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?');
    expect(closeCheckAskLine({ kind: 'question', summary: 'request_user_input' }, agents)).toBe('Codex asks a question in its Terminal');
    expect(closeCheckAskLine({ summary: 'request_user_input' }, agents)).toBe('Codex asks a question in its Terminal');
    expect(closeCheckAskLine({ kind: 'question', summary: 'Which branch?' }, agents)).toBe('Which branch?');
  });
});
