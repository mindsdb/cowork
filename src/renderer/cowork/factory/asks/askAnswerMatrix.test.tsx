import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FactoryAskCards } from './FactoryAskCards';
import type { FactoryAsk } from './types';
import { openMore } from './askRowsTesting';

/* Every answer a card offers, by kind of ask and grant, so a change to how a
   card looks can't add or drop a way to answer it. The same table holds at
   factory-m0 before the one-box card and after it. */

const base: FactoryAsk = {
  ask_id: 'ask', kind: 'permission', project_id: 'demo', session_id: 'build-2', agent_name: 'build-2', harness: 'claude_code',
  work_item_id: '12', summary: 'Bash', opened_at: '2026-12-01T09:30:00Z', opened_seq: 4,
  state: 'open', grant: { type: 'command', command: 'make deploy', paths: [], hosts: [], arguments: [], patch: null, withheld: null,
    program: null, choices: [{ decision: 'allow_rule', keeps: ['make deploy *'], warning: 'editable_scripts' },
      { decision: 'allow_auto', keeps: [], warning: null }] },
  questions: [], secret: false, answerable_in: ['inbox', 'tab'], expires_at: null, decision: null,
  sent_at: null, refused_at: null, repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false,
};
const grant = (fields: Partial<NonNullable<FactoryAsk['grant']>>) => ({ ...base.grant!, arguments: [], patch: null, withheld: null, program: null, choices: [], ...fields });
const options = (...labels: string[]) => labels.map(label => ({ label, description: null }));
const longCommand = 'pnpm test --filter ' + 'sync-job-'.repeat(220) + 'end';
const antonQuestion: FactoryAsk = {
  ...base, kind: 'question', grant: null, source: 'anton_stream', harness: 'anton', session_id: 'conv-1', agent_name: 'Anton',
  conversation_id: 'conv-1', question_id: 'ask:1', summary: 'Which database?', expiry_effect: 'model_told',
  expires_at: new Date(Date.now() + 4 * 60_000).toISOString(),
  questions: [{ text: 'Which database?', multi_select: false, is_other: true, options: [
    { label: 'Postgres', description: null, value: 'pg' }, { label: 'MySQL', description: null, value: 'my' }] }],
};

const fixtures: Record<string, FactoryAsk> = {
  command: base,
  fileWrite: { ...base, summary: 'Write', grant: grant({ type: 'file_write', command: null, paths: ['/repo/src/sync.ts'] }) },
  network: { ...base, summary: 'WebFetch', grant: grant({ type: 'network', command: null, hosts: ['api.example.org'] }) },
  mcpTool: { ...base, summary: 'mcp__docs__read', grant: grant({ type: 'mcp_tool', command: null, tool_name: 'mcp__docs__read',
    arguments: [{ name: 'url', value: 'https://docs.example.org/sync' }] }) },
  readPath: { ...base, summary: 'Read', grant: grant({ type: 'other', command: null, tool_name: 'Read', paths: ['/repo/README.md'] }) },
  longCommand: { ...base, grant: grant({ command: longCommand }) },
  codexEngine: { ...base, source: 'engine', harness: 'codex_engine', grant: grant({ command: 'pnpm test --filter sync' }) },
  /* A Codex tab's permission as the sidecar opens it from Codex's hook: held
     for the Inbox for 30 seconds, then left to Codex's Terminal. The sidecar
     strips any rule from it (prepare_opening in cowork-server's
     cowork/factory/ask_answers.py), so the Inbox allows it once or denies it. */
  codexTab: { ...base, harness: 'codex_tab', source: 'hook', answerable_in: ['inbox'], expiry_effect: 'tab_dialog',
    expires_at: new Date(Date.now() + 30_000).toISOString(), grant: grant({ command: 'curl -sI https://api.github.com' }) },
  codexTabTerminal: { ...base, harness: 'codex_tab', source: 'hook', answerable_in: ['tab'], grant: grant({ command: 'curl -sI https://api.github.com' }) },
  tabOnly: { ...base, answerable_in: ['tab'] },
  secret: { ...base, secret: true },
  noGrant: { ...base, grant: null },
  redacted: { ...base, grant: grant({ command: 'read [redacted]' }) },
  sent: { ...base, sent_at: base.opened_at },
  disconnected: { ...base, disconnected: true },
  allowed: { ...base, state: 'answered', decision: 'allow_once' },
  withdrawn: { ...base, state: 'withdrawn', withdrawal_reason: 'Agent ended' },
  expired: { ...base, state: 'expired' },
  question: { ...base, kind: 'question', grant: null, summary: 'Back off exponentially, or retry every 30 seconds?',
    questions: [{ text: 'Back off exponentially, or retry every 30 seconds?', options: options('Exponential', 'Every 30 s'), multi_select: false, is_other: true }] },
  agentQuestion: { ...base, kind: 'question', source: 'mcp', grant: null, expiry_effect: 'no_answer', summary: 'Which side?',
    questions: [{ text: 'Which side?', options: options('left', 'right'), multi_select: false, is_other: true }] },
  multiQuestion: { ...base, kind: 'question', grant: null, summary: 'Which branches?',
    questions: [{ text: 'Which branches?', options: options('main', 'release'), multi_select: true, is_other: true }] },
  plan: { ...base, kind: 'plan_review', grant: null, summary: 'Retry three times with backoff', plan: 'Retry three times with backoff',
    source: 'sidecar', handoff: { kind: 'plan', flow_agent: 'build', report_written: false },
    parts: [{ label: 'Retry', behavior: 'Wrap the call.', repository_ids: ['app'], low_hours: 2, high_hours: 3 }] },
  codexPlan: { ...base, kind: 'plan_review', grant: null, harness: 'codex_engine', source: 'sidecar',
    summary: 'Retry three times with backoff', plan: 'Retry three times with backoff',
    handoff: { kind: 'plan', flow_agent: 'debug', report_written: false }, parts: [] },
  signOff: { ...base, kind: 'sign_off', grant: null, summary: 'Build opened PR #812.',
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } },
  ended: { ...base, kind: 'next_agent', grant: null, summary: 'Build ended without a hand-off.',
    handoff: { kind: 'ended', flow_agent: 'build', report_written: false },
    proposal: { flow_agent: 'review', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
      start_line: '', proposed_by_session_id: null, proposed_by_name: null } },
  final: { ...base, kind: 'next_agent', grant: null, summary: 'Answer written.',
    handoff: { kind: 'final', flow_agent: 'answer', report_written: true } },
  /* As cowork-server's anton_stream adapter opens them: a question whose
     options carry Anton's values, and a write approval, whose expiry lets
     Anton go on without the write. */
  antonQuestion,
  antonApproval: { ...antonQuestion, summary: 'Write config.yaml?', expiry_effect: 'deny',
    questions: [{ text: 'Write config.yaml?', multi_select: false, is_other: false, options: [
      { label: 'Approve', description: null, value: 'approve' }, { label: 'Deny', description: null, value: 'deny' }] }] },
  antonSent: { ...antonQuestion, sent_at: base.opened_at },
  antonDisconnected: { ...antonQuestion, disconnected: true },
  antonExpired: { ...antonQuestion, state: 'expired', closed_at: '2026-12-01T10:29:30Z' },
  /* As cowork-server's Claude Code hooks open them: AskUserQuestion's
     questions and ExitPlanMode's plan, answerable in the Inbox on a Claude
     Code that takes an answer from it, and in the Terminal alone otherwise
     or after the sidecar restarts. */
  ...hookFixtures(),
};

function hookFixtures(): Record<string, FactoryAsk> {
  const hookQuestion: FactoryAsk = { ...base, kind: 'question', source: 'hook', grant: null, summary: 'AskUserQuestion',
    questions: [{ text: 'Back off exponentially, or retry every 30 seconds?', options: options('Exponential', 'Every 30 s'),
      multi_select: false, is_other: true }] };
  const hookPlan: FactoryAsk = { ...base, kind: 'plan_review', source: 'hook', grant: null, summary: 'ExitPlanMode', handoff: null,
    plan: '# Retry the sync job\n\n- Wait 1, 2 and 4 s between three tries.' };
  const coordinatorPlan: FactoryAsk = { ...hookPlan, work_item_id: null, session_id: 'coordinator-1' };
  return {
    hookQuestion,
    hookQuestionTabOnly: { ...hookQuestion, answerable_in: ['tab'] },
    hookMultiQuestion: { ...hookQuestion, questions: [hookQuestion.questions[0],
      { text: 'Which branches?', options: options('main', 'release'), multi_select: true, is_other: true }] },
    hookQuestionSent: { ...hookQuestion, sent_at: base.opened_at },
    hookPlan,
    hookPlanTabOnly: { ...hookPlan, answerable_in: ['tab'] },
    hookPlanSent: { ...hookPlan, sent_at: base.opened_at },
    hookPlanDisconnected: { ...hookPlan, disconnected: true },
    hookPlanAccepted: { ...hookPlan, state: 'answered', decision: 'plan_accepted' },
    coordinatorPlan,
    coordinatorQuestion: { ...hookQuestion, work_item_id: null, session_id: 'coordinator-1' },
  };
}

const ANSWERS = ['Allow once', 'Deny', 'Deny with a note', 'Don’t ask again for make deploy *',
  'Switch to auto mode, which answers these prompts for you', 'Send answer', 'Exponential', 'Every 30 s', 'left', 'right',
  'Approve plan', 'Sign off', 'Send back', 'Run again', 'Start', 'Not now', 'Open Terminal', 'Open the agent',
  'Postgres', 'MySQL', 'Approve', 'More time', 'Keep planning', 'Open the plan', 'Approve fix plan', 'Approve build plan'];

/* Each offered answer, on a button or in the ⋯ menu, with "off" when it
   shows but can't be clicked. At most two are buttons, beside a question's
   or a permission's choices. */
async function answers(ask: FactoryAsk): Promise<string[]> {
  render(<FactoryAskCards asks={[ask]} workItemTitle={() => 'Add retry to the sync job'} onAnswer={vi.fn(async () => {})}
    onOpenTerminal={vi.fn()} onOpenAgent={vi.fn()} />);
  const article = screen.getByRole('article');
  const card = within(article);
  const offered = ANSWERS.flatMap(name => card.queryAllByRole('button', { name }).map(button =>
    ({ name, off: (button as HTMLButtonElement).disabled })));
  if (card.queryByRole('button', { name: 'More actions' })) {
    /* An item's label is its first line, over why it is off. */
    for (const item of (await openMore(article)).getAllByRole('menuitem')) {
      offered.push({ name: (item.querySelector('span > span') ?? item.firstElementChild)!.textContent!, off: item.getAttribute('aria-disabled') === 'true' });
    }
  }
  return offered.sort((a, b) => ANSWERS.indexOf(a.name) - ANSWERS.indexOf(b.name)).map(({ name, off }) => off ? `${name} (off)` : name);
}

afterEach(() => { vi.restoreAllMocks(); });

describe('the answers each ask card offers', () => {
  it.each(Object.entries({
    command: ['Allow once', 'Deny', 'Deny with a note', 'Don’t ask again for make deploy *', 'Switch to auto mode, which answers these prompts for you', 'Open Terminal'],
    fileWrite: ['Allow once', 'Deny', 'Deny with a note', 'Open Terminal'],
    network: ['Allow once', 'Deny', 'Deny with a note', 'Open Terminal'],
    mcpTool: ['Allow once', 'Deny', 'Deny with a note', 'Open Terminal'],
    readPath: ['Allow once', 'Deny', 'Deny with a note', 'Open Terminal'],
    longCommand: ['Allow once', 'Deny', 'Deny with a note', 'Open Terminal'],
    /* The engine takes no note. */
    codexEngine: ['Allow once', 'Deny'],
    codexTab: ['Allow once', 'Deny', 'Deny with a note'],
    codexTabTerminal: ['Open Terminal'],
    tabOnly: ['Open Terminal'],
    secret: ['Open Terminal'],
    noGrant: ['Open Terminal'],
    redacted: ['Open Terminal'],
    sent: ['Allow once (off)', 'Deny (off)', 'Deny with a note (off)', 'Don’t ask again for make deploy * (off)', 'Switch to auto mode, which answers these prompts for you (off)', 'Open Terminal'],
    disconnected: ['Allow once (off)', 'Deny (off)', 'Deny with a note (off)', 'Don’t ask again for make deploy * (off)', 'Switch to auto mode, which answers these prompts for you (off)', 'Open Terminal'],
    allowed: [],
    withdrawn: [],
    expired: [],
    question: ['Send answer (off)'],
    agentQuestion: ['Send answer (off)', 'left', 'right'],
    multiQuestion: ['Send answer (off)'],
    plan: ['Approve build plan'],
    codexPlan: ['Open the agent', 'Approve fix plan'],
    signOff: ['Sign off', 'Send back'],
    ended: ['Run again', 'Start'],
    final: [],
    antonQuestion: ['Send answer (off)', 'Postgres', 'MySQL', 'More time'],
    antonApproval: ['Deny', 'Send answer (off)', 'Approve', 'More time'],
    antonSent: ['Send answer (off)', 'More time (off)'],
    antonDisconnected: ['Send answer (off)', 'Postgres (off)', 'MySQL (off)', 'More time (off)'],
    antonExpired: ['Open the agent'],
    hookQuestion: ['Send answer (off)', 'Exponential', 'Every 30 s'],
    hookQuestionTabOnly: ['Open Terminal'],
    hookMultiQuestion: ['Send answer (off)'],
    hookQuestionSent: ['Send answer (off)'],
    hookPlan: ['Approve plan', 'Open the agent', 'Keep planning'],
    hookPlanTabOnly: ['Open Terminal'],
    hookPlanSent: ['Approve plan (off)', 'Open the agent', 'Keep planning (off)'],
    hookPlanDisconnected: ['Approve plan (off)', 'Open the agent', 'Keep planning (off)'],
    hookPlanAccepted: [],
    coordinatorPlan: ['Approve plan', 'Open the agent', 'Keep planning'],
    coordinatorQuestion: ['Send answer (off)', 'Exponential', 'Every 30 s'],
  }))('%s', async (name, expected) => {
    expect(await answers(fixtures[name])).toEqual(expected);
  });
});

/* The row of each open ask that is not an error carries one primary at
   most, so the row says which button answers it. Plan's draft adds its own
   case: its sign-off waits in Details, which its row's primary opens. */
const planDraft: FactoryAsk = { ...base, kind: 'sign_off', grant: null, summary: '# Add retry to the sync job\n\nWrap the call.',
  handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false } };
const pageQuestion: FactoryAsk = { ...fixtures.question, answerable_in: ['inbox'], page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan' };

describe("the primary on each open ask's row", () => {
  it.each(Object.entries({ ...fixtures, planDraft, pageQuestion }).filter(([, ask]) => ask.state === 'open'))('%s has one primary at most', (_name, ask) => {
    render(<FactoryAskCards layout="rows" asks={[ask]} workItemTitle={() => 'Add retry to the sync job'} onAnswer={vi.fn(async () => {})}
      onOpenTerminal={vi.fn()} onOpenAgent={vi.fn()} />);
    const row = document.querySelector<HTMLElement>('.factory-ask-row');
    expect(row).not.toBeNull();
    expect(row!.querySelectorAll('.btn.primary').length).toBeLessThanOrEqual(1);
  });

  it.each([
    ['planDraft', planDraft, 'Review and sign off'],
    ['signOff', fixtures.signOff, 'Sign off'],
    ['question', fixtures.question, 'Answer'],
    ['pageQuestion', pageQuestion, 'Answer'],
    ['agentQuestion', fixtures.agentQuestion, 'Answer'],
  ])('%s has its primary', (_name, ask, label) => {
    render(<FactoryAskCards layout="rows" asks={[ask]} workItemTitle={() => 'Add retry to the sync job'} onAnswer={vi.fn(async () => {})}
      onOpenTerminal={vi.fn()} onOpenAgent={vi.fn()} />);
    const primary = document.querySelectorAll<HTMLElement>('.factory-ask-row .btn.primary');
    expect([...primary].map(button => button.firstChild?.textContent)).toEqual([label]);
  });

  /* Details can't answer these, so the row offers no button that opens
     Details to answer: a secret, an ask its terminal alone answers, a draft
     with no opening sequence, whose Sign off Details keeps off, and a
     question whose answer already went out. */
  it.each([
    ['a secret draft', { ...planDraft, secret: true }],
    ['a draft with no opening sequence', { ...planDraft, opened_seq: null }],
    ['a draft its terminal answers', { ...planDraft, answerable_in: ['tab'] }],
    ['a secret question', { ...fixtures.question, secret: true }],
    ['a question its terminal answers', { ...fixtures.question, answerable_in: ['tab'] }],
    ['a question already sent', { ...fixtures.question, sent_at: base.opened_at }],
  ] satisfies [string, FactoryAsk][])('%s offers neither Answer nor Review and sign off', (_name, ask) => {
    render(<FactoryAskCards layout="rows" asks={[ask]} workItemTitle={() => 'Add retry to the sync job'} onAnswer={vi.fn(async () => {})}
      onOpenTerminal={vi.fn()} onOpenAgent={vi.fn()} />);
    const row = document.querySelector<HTMLElement>('.factory-ask-row')!;
    expect(within(row).queryByRole('button', { name: /^Answer$|Review and sign off/ })).toBeNull();
  });
});
