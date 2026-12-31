import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { sharedTranslator } from '../../../lib/i18n';
import { ask, DRAFT_PR } from '../inbox/inboxFixtures';
import japanese from '../../../../shared/i18n/locales/ja/factory.json';
import type { Translate } from '../inbox/inboxLabels';
import { askCardHeading, askHeadings, closeCheckAskLine, grantQuestion, hookPlanWords, hookQuestionHeading, lonePath, nodeText, pathParts } from './askHeading';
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
  it("read Debug's plan at its Fix plan step as a fix plan, as its Approve fix plan button does", () => {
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

  it.each([
    ['ticket', 'Create the Linear ticket'], ['sub_issues', 'Create the Linear sub-issues'], ['update', 'Update the Linear issue'],
  ] as const)("reads a Linear ask's %s in the window's words, whatever the sidecar's summary says", (linear_kind, summary) => {
    const heading = factory('asks.linear.heading.' + linear_kind);
    expect(line({ kind: 'reaches_people', summary, linear_kind })).toBe(heading);
    // The Done dialog's rows carry no kind.
    expect(line({ summary, linear_kind })).toBe(heading);
    expect(heading).not.toBe(summary);
  });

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
    expect(line({ kind: 'permission', summary: 'AskUserQuestion' })).toBe('AskUserQuestion');
  });

  it("keeps a draft PR's question, a Codex tab's Plan mode question and any other summary as they read", () => {
    expect(line({ kind: 'reaches_people', summary: 'Push?', draft_pr: DRAFT_PR }))
      .toBe('Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?');
    expect(closeCheckAskLine({ kind: 'question', summary: 'request_user_input' }, agents)).toBe('Codex asks a question in its Terminal');
    expect(closeCheckAskLine({ summary: 'request_user_input' }, agents)).toBe('Codex asks a question in its Terminal');
    expect(line({ kind: 'question', summary: 'Which branch?' })).toBe('Which branch?');
  });

  /* A Plan draft of up to 65,536 characters waits as a sign-off, and its
     next-agent card carries it too: each takes one line of the list, as
     its row does. */
  it('reads a summary of many lines by its one line, on a row with its kind or without one', () => {
    const draft = '# Add retry to the sync job\n\nThe sync job fails on the first `503`.\n\n- The job retries three times.';
    expect(line({ kind: 'sign_off', summary: draft })).toBe('Add retry to the sync job');
    expect(line({ kind: 'next_agent', summary: draft })).toBe('Add retry to the sync job');
    expect(line({ summary: draft })).toBe('Add retry to the sync job');
    const { container } = render(<p>{closeCheckAskLine({ kind: 'sign_off', summary: 'TLDR; Run `npm test` first.\n\nThen ship.' }, agents)}</p>);
    expect(container.textContent).toBe('Run npm test first.');
    expect(container.querySelector('code')).toHaveTextContent(/^npm test$/);
  });

  /* What these cards ask is an agent's own Markdown, as in their rows. */
  it.each([
    ['sign_off', 'TLDR; Fixed the flaky test in [#12](https://code.example.test/pull/12).', 'Fixed the flaky test in #12.'],
    ['next_agent', 'TLDR; The build is ready for *Review*.', 'The build is ready for Review.'],
    ['skill_stop', '- Which **region** should the deploy use?', 'Which region should the deploy use?'],
    ['sign_off', 'TLDR;', 'TLDR;'],
  ])('reads a %s summary of one line without its marks: %s', (kind, summary, words) => {
    expect(line({ kind, summary })).toBe(words);
  });

  it('leaves an empty summary empty, so the Done dialog names the ask by its id', () => {
    expect(closeCheckAskLine({ kind: 'sign_off', summary: '' }, agents)).toBe('');
    expect(closeCheckAskLine({ summary: '' }, agents) || 'ask-1').toBe('ask-1');
  });
});

describe("a path's head and tail", () => {
  const alpha = '/Users/x/.claude/skills/alpha/SKILL.md';
  const beta = '/Users/x/.claude/skills/beta/SKILL.md';
  it.each<[string, string, string[], string]>([
    ['takes the folder that tells it from a file of the same name', alpha, [beta], 'alpha/SKILL.md'],
    ['tells the other file apart too', beta, [alpha], 'beta/SKILL.md'],
    ['is the file name with no other ask', alpha, [], 'SKILL.md'],
    ['is the file name beside a file of another name', alpha, ['/repo/README.md'], 'SKILL.md'],
    ['is the file name beside the same path', alpha, [alpha], 'SKILL.md'],
    ['still tells a third file apart beside the same path', alpha, [alpha, beta], 'alpha/SKILL.md'],
    ['takes as many folders as the closest other path needs', '/a/one/src/index.ts', ['/a/two/src/index.ts', '/b/lib/index.ts'], 'one/src/index.ts'],
    ['matches whole folder names, never part of one', '/a/my-src/index.ts', ['/a/src/index.ts'], 'my-src/index.ts'],
    ['is the file name where another path ends with all of it', 'src/index.ts', ['/repo/src/index.ts'], 'index.ts'],
    ['is the whole of a bare file name', 'README.md', [], 'README.md'],
    ["keeps a folder's closing slash", '/repo/one/docs/', ['/repo/two/docs/'], 'one/docs/'],
    ["is a folder's name and its closing slash with no other ask", '/repo/docs/', [], 'docs/'],
    ["is a folder's name and its closing slash beside a file of another name", '/repo/docs/', ['/repo/README.md'], 'docs/'],
    ['reads Windows separators', 'C:\\skills\\alpha\\SKILL.md', ['C:\\skills\\beta\\SKILL.md'], 'alpha\\SKILL.md'],
  ])('%s', (_, path, others, tail) => {
    expect(pathParts(path, others)).toEqual({ head: path.slice(0, path.length - tail.length), tail });
  });
});

describe("a permission row's question around a path in parts", () => {
  const alpha = '/Users/x/.claude/skills/alpha/SKILL.md';
  const beta = '/Users/x/.claude/skills/beta/SKILL.md';
  type Grant = NonNullable<FactoryAsk['grant']>;
  const grant = (fields: Partial<Grant> = {}): Grant => ({
    type: 'other', tool_name: 'Read', command: null, paths: [alpha], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [], ...fields });
  const drawn = (line: ReactNode) => render(<p>{line}</p>).container.querySelector('p')!.innerHTML;
  const HEAD = '<span class="factory-ask-path__head"><span>/Users/x/.claude/skills/</span></span>';
  const TAIL = '<span class="factory-ask-path__tail"><span>alpha/SKILL.md</span></span>';

  /* ask-cards.css cuts a row's line in this order: the head, the words after
     the path, the tail. Each needs a box of its own for that: each part's
     words in a box inside the part, and the words after the path in one
     element. */
  it("holds each part's words in a box of their own, and the words after the path in one element", () => {
    expect(drawn(grantQuestion(grant(), factory, [beta])))
      .toBe(`Use <code>Read</code> on <code class="factory-ask-path">${HEAD}${TAIL}</code><span class="factory-ask-after-path">?</span>`);
    expect(drawn(grantQuestion(grant({ type: 'file_write', tool_name: 'Write' }), factory, [beta])))
      .toBe(`Write to <code class="factory-ask-path">${HEAD}${TAIL}</code><span class="factory-ask-after-path">?</span>`);
  });

  /* Japanese says the path first, so its tool and the rest of the sentence follow the path. */
  it('holds everything a language says after the path in that element, its tool included', () => {
    const t: Translate = (key, vars) => key === 'asks.grantQuestion.toolOn'
      ? japanese.asks.grantQuestion.toolOn.replace('{tool}', String(vars?.tool)).replace('{values}', String(vars?.values)) : key;
    expect(japanese.asks.grantQuestion.toolOn.startsWith('{values}')).toBe(true);
    expect(drawn(grantQuestion(grant(), t, [beta])))
      .toBe(`<code class="factory-ask-path">${HEAD}${TAIL}</code><span class="factory-ask-after-path"> に <code>Read</code> を使用しますか？</span>`);
  });

  it("says the line's words in one run, for the name of a row that draws them in parts", () => {
    expect(nodeText(grantQuestion(grant(), factory, [beta]))).toBe(`Use Read on ${alpha}?`);
    expect(nodeText(grantQuestion(grant({ paths: ['C:\\skills\\alpha\\SKILL.md'] }), factory, []))).toBe('Use Read on C:\\skills\\alpha\\SKILL.md?');
    expect(nodeText(grantQuestion(grant({ type: 'file_write', tool_name: 'Write', paths: ['README.md'] }), factory, []))).toBe('Write to README.md?');
  });

  it('draws in parts only a grant that names one path and nothing else, and only for a row', () => {
    const whole = `Use <code>Read</code> on <code>${alpha}</code>?`;
    expect(lonePath(grant())).toBe(alpha);
    /* A card, and the Inbox's Needs you row, pass no other paths. */
    expect(drawn(grantQuestion(grant(), factory))).toBe(whole);
    for (const [fields, line] of [
      [{ paths: [alpha, beta] }, `Use <code>Read</code> on <code>${alpha}</code> and <code>${beta}</code>?`],
      [{ command: 'cat', paths: [alpha] }, `Use <code>Read</code> on <code>cat</code> and <code>${alpha}</code>?`],
      [{ type: 'command', command: 'npm test', paths: [alpha] }, 'Run <code>npm test</code>?'],
      [{ type: 'command', command: 'rm -rf build', paths: [alpha], withheld: 'too_long', program: 'rm' }, 'Run <code>rm</code>?'],
    ] as [Partial<Grant>, string][]) {
      expect(lonePath(grant(fields)), line).toBeNull();
      expect(drawn(grantQuestion(grant(fields), factory, [beta])), line).toBe(line);
    }
  });
});

describe("a hand-off's question", () => {
  const signOff = (summary: string, fields: Partial<FactoryAsk> = {}): FactoryAsk => ask('sign-off-1', {
    kind: 'sign_off', agent_name: 'Start work', summary, handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false }, ...fields,
  });
  const words = (node: ReactNode) => render(<p>{node}</p>).container.textContent;
  /* A draft, and its lines under the heading that names it. */
  const UNDER_DRAFT = '\nThe sync job fails on the first `503`.\n\n- The job retries three times.';
  const DRAFT = '# Add retry to the sync job\n' + UNDER_DRAFT;

  it('asks a one-line summary as written, and holds nothing to draw under it', () => {
    for (const summary of ['The parser keeps `line breaks` in **every** summary.', 'One line, then a line end.\n', '\n\nOne line after blank ones.']) {
      const headings = askHeadings(signOff(summary), factory);
      expect(headings.question).toBe(summary);
      expect(headings.handoffText).toBeNull();
      expect(headings.handoffFold).toBeNull();
    }
  });

  it("asks a longer summary's one line and holds the text under it, and the side bar's row repeats the line", () => {
    const headings = askHeadings(signOff(DRAFT), factory);
    expect(words(headings.question)).toBe('Add retry to the sync job');
    expect(headings.handoffText).toBe(UNDER_DRAFT);
    expect(headings.summary).toBe(DRAFT);
    expect(words(askCardHeading(signOff(DRAFT), undefined, factory))).toBe('Add retry to the sync job');
    /* Its TLDR line names it, with each code span as code. */
    const tldr = askHeadings(signOff('Intro.\nTLDR; Run `npm test` first.'), factory);
    const { container } = render(<p>{tldr.question}</p>);
    expect(container.textContent).toBe('Run npm test first.');
    expect(container.querySelector('code')).toHaveTextContent(/^npm test$/);
    /* A hand-off of any other agent and kind reads the same way. */
    const final = askHeadings(signOff(DRAFT, { kind: 'next_agent', handoff: { kind: 'final', flow_agent: 'answer', report_written: true } }), factory);
    expect(words(final.question)).toBe('Add retry to the sync job');
    expect(final.handoffText).toBe(UNDER_DRAFT);
  });

  /* Each summary, the one line that names it, and the text under that line. */
  it.each([
    ['a heading', DRAFT, 'Add retry to the sync job', UNDER_DRAFT],
    ['a heading with marks inside', '## **Add** `retry`\nIt runs three times.', 'Add retry', 'It runs three times.'],
    ['a heading written over a row of =', 'Add retry\n=========\n\nIt runs three times.', 'Add retry', '\nIt runs three times.'],
    ['a TLDR line', 'TLDR; Start work wrote the plan.\n\n## What Build does\n1. Add `fee(amount)`.', 'Start work wrote the plan.',
      '\n## What Build does\n1. Add `fee(amount)`.'],
    ["a paragraph's first line", '\nThe parser is fixed.\r\nAll tests pass.', 'The parser is fixed.', 'All tests pass.'],
    /* A TLDR label alone on its line names nothing, so it goes with the first line with words, which names the summary. */
    ['a TLDR label alone on its line, and the line under it', 'TLDR;\n\nThe parser is fixed.\n\nMore.', 'The parser is fixed.', '\nMore.'],
    ['a bold TLDR label alone on its line, and the heading under it', '**TLDR:**\n# Add retry\n\nIt retries three times.', 'Add retry',
      '\nIt retries three times.'],
  ])('leaves %s out of the text under the one line that says it', (_first, summary, line, under) => {
    const headings = askHeadings(signOff(summary), factory);
    expect(words(headings.question)).toBe(line);
    expect(headings.handoffText).toBe(under);
  });

  it.each([
    ['a later TLDR line names the summary', '# Report\n\nTLDR; The parser is fixed.\n\nIt keeps each line break.', 'The parser is fixed.'],
    ['the first line is a list item', '- The job retries three times.\n- Each wait is logged.', 'The job retries three times.'],
    /* A Plan draft's Story heading labels a section, so the card keeps it over the sentence that names the draft. */
    ['a Story sentence names the summary', '## Story\n\nThe sync job should retry. Today it fails once.\n\n## Scope\n\nThe job.', 'The sync job should retry.'],
    ['the first line is a numbered item', '1. Add the retry.\n2. Log each wait.', 'Add the retry.'],
    ['the first line is a quote', '> The job fails on the first try.\nIt should retry.', 'The job fails on the first try.'],
    ['the first line opens a code fence', '```python\nretry(3)\n```', 'retry(3)'],
    ['the first line opens a table', '| Step | Owner |\n| --- | --- |\n| Build | Ada |', '| Step | Owner |'],
    ['the first line opens a table with no | at its edges', 'Step | Owner\n--- | ---\nBuild | Ada', 'Step | Owner'],
    /* The card draws these lines as written, not as HTML (FactoryAskCards.test.tsx, a draft's every character). */
    ['the first line opens an HTML block', '<details>\nThe job retries.\n</details>', '<details>'],
    ['the first line is a rule', '---\n# Add retry\n\nIt retries three times.', 'Add retry'],
    ['the first line opens a math block', '$$\nE = mc^2\n$$\n\nThe formula holds.', 'E = mc^2'],
    /* The one line draws a link, an image and a strike as plain text, so the text keeps the line that holds them. */
    ['the first line holds a link', '# [NW-128](https://linear.app/acme/issue/NW-128) Add retry\n\nIt retries three times.', 'NW-128 Add retry'],
    ['the TLDR line holds a link', 'TLDR; [PR #12](https://github.com/acme/app/pull/12) is ready.\n\nTests pass.', 'PR #12 is ready.'],
    ['the first line holds an image', '![Retry flow](flow.png) Add retry\n\nIt retries three times.', 'Retry flow Add retry'],
    ['the first line holds an autolink', '# <https://linear.app/acme/issue/NW-128> Add retry\n\nIt retries three times.',
      '<https://linear.app/acme/issue/NW-128> Add retry'],
    ['the first line holds a reference link', '# [NW-128][1] Add retry\n\nIt retries three times.\n\n[1]: https://linear.app/acme/issue/NW-128',
      '[NW-128][1] Add retry'],
    /* The one line keeps a strike's tildes, so struck words never read as kept ones. */
    ['the first line holds struck words', 'Delete ~~all~~ stale rows.\n\nKeep the last 30 days.', 'Delete ~~all~~ stale rows.'],
    ['the first line holds words struck with one tilde', 'Delete ~all~ stale rows.\n\nKeep the last 30 days.', 'Delete ~all~ stale rows.'],
    /* Under a lone TLDR label, the line with words keeps the label when it keeps its own place. */
    ['a TLDR label stands alone over a list', 'TLDR;\n\n- The parser is fixed.\n- Tests pass.', 'The parser is fixed.'],
  ])('keeps every line under the one line when %s', (_why, summary, line) => {
    const headings = askHeadings(signOff(summary), factory);
    expect(words(headings.question)).toBe(line);
    expect(headings.handoffText).toBe(summary);
  });

  /* A proposal's card keeps its Start box right under the question, and
     folds the summary under the Start box without the line the question
     says, as a sign-off's card draws it under the question. */
  it.each([
    ['Plan proposes Build', 'start_work', 'build'],
    ['Build proposes Review', 'build', 'review'],
  ] as const)("asks a longer summary's one line alone when %s, and folds the text under that line", (_who, from, to) => {
    const offer: Partial<FactoryAsk> = { kind: 'next_agent', handoff: { kind: 'next', flow_agent: from, report_written: true } };
    const proposal = { flow_agent: to, harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
      start_line: 'Read work item 1.', proposed_by_session_id: null, proposed_by_name: null } as const;
    const proposed = askHeadings(signOff(DRAFT, { ...offer, proposal }), factory);
    expect(words(proposed.question)).toBe('Add retry to the sync job');
    expect(proposed.handoffText).toBeNull();
    expect(proposed.handoffFold).toBe(UNDER_DRAFT);
    expect(proposed.summary).toBe(DRAFT);
    /* A TLDR line that names the summary leaves the fold too, and a later one keeps every line. */
    const tldr = 'TLDR; Start work wrote the plan.\n\n## What Build does\n1. Add `fee(amount)`.';
    expect(askHeadings(signOff(tldr, { ...offer, proposal }), factory).handoffFold).toBe('\n## What Build does\n1. Add `fee(amount)`.');
    const later = '# Report\n\nTLDR; The parser is fixed.\n\nIt keeps each line break.';
    expect(askHeadings(signOff(later, { ...offer, proposal }), factory).handoffFold).toBe(later);
    /* A heading that is all the summary says leaves nothing to fold. */
    expect(askHeadings(signOff('Add retry\n=========', { ...offer, proposal }), factory).handoffFold).toBeNull();
    /* A one-line summary is all in the question, so nothing folds. */
    for (const line of ['Add retry to the sync job.', 'Add retry to the sync job.\n']) {
      expect(askHeadings(signOff(line, { ...offer, proposal }), factory).handoffFold).toBeNull();
    }
    /* The same hand-off with no proposal has no Start box, and keeps its text. */
    const bare = askHeadings(signOff(DRAFT, { ...offer, proposal: null }), factory);
    expect(words(bare.question)).toBe('Add retry to the sync job');
    expect(bare.handoffText).toBe(UNDER_DRAFT);
    expect(bare.handoffFold).toBeNull();
  });

  it('holds nothing to draw under a heading that is all the summary says', () => {
    const headings = askHeadings(signOff('Add retry\n========='), factory);
    expect(words(headings.question)).toBe('Add retry');
    expect(headings.handoffText).toBeNull();
  });

  it('leaves a plan under review, an ended hand-off and an ask that is no hand-off on their own question', () => {
    const plan = askHeadings(signOff(DRAFT, { kind: 'plan_review', agent_name: 'Build', source: 'sidecar', plan: DRAFT,
      handoff: { kind: 'plan', flow_agent: 'build', report_written: false } }), factory);
    expect(plan.question).toBe('Approve Build’s plan?');
    expect(plan.handoffText).toBeNull();
    const ended = askHeadings(signOff(DRAFT, { kind: 'next_agent', handoff: { kind: 'ended', flow_agent: 'build', report_written: false } }), factory);
    expect(ended.question).toBe('Build ended without a hand-off.');
    expect(ended.handoffText).toBeNull();
    const question = askHeadings(ask('question-2', { kind: 'question', source: 'mcp', summary: 'Which side?\nPick one.' }), factory);
    expect(question.handoffText).toBeNull();
  });

  it('keeps the summary as the question when no line of it holds words, so the card never asks an empty line', () => {
    for (const summary of ['TLDR;\n\n---', '**TLDR:**\n\n***']) {
      const headings = askHeadings(signOff(summary), factory);
      expect(headings.question).toBe(summary);
      expect(headings.handoffText).toBeNull();
    }
  });

  it('names a row by its first line with a letter or a digit, past a rule or a lone TLDR label', () => {
    expect(words(askCardHeading(signOff('***\n\nShip the retry.\n\nIt is tested.'), undefined, factory))).toBe('Ship the retry.');
    expect(words(askCardHeading(signOff('TLDR;\nShip the retry.\n\nIt is tested.'), undefined, factory))).toBe('Ship the retry.');
  });
});

/* An agent reports its skill's own stop with a summary, which may be a whole
   design. The user approves from that text, so it reads as a sign-off's does. */
describe("a declared stop's question", () => {
  const stop = (summary: string): FactoryAsk => ask('stop-1', { kind: 'skill_stop', skill_step_id: 'ux', agent_name: 'Plan', source: 'sidecar', summary });
  const words = (node: ReactNode) => render(<p>{node}</p>).container.textContent;
  const UNDER = '\n- Keep the **old** reader\n- Add a second reader\n\nIt ships behind a flag.';

  it("asks a longer summary's one line and holds the text under it, as a sign-off does", () => {
    const summary = '## The parser design\n' + UNDER;
    const headings = askHeadings(stop(summary), factory);
    expect(words(headings.question)).toBe('The parser design');
    expect(headings).toMatchObject({ handoffText: UNDER, handoffFold: null, questionText: null, summary });
    expect(words(askCardHeading(stop(summary), undefined, factory))).toBe('The parser design');
  });

  it('asks a one-line summary as written, and holds nothing to draw under it', () => {
    const summary = 'Approve the `parser` change?';
    expect(askHeadings(stop(summary), factory)).toMatchObject({ question: summary, handoffText: null, handoffFold: null, questionText: null });
  });
});

/* ask_user's question is one text, which an agent may write over many lines
   of Markdown. */
describe("a question's heading and the text under it", () => {
  const words = (node: ReactNode) => render(<p>{node}</p>).container.textContent;
  const UNDER = '\n### First-time setup\n\n- **Outcome:** Run `make dev` once.';
  const LONG = 'Add **this** initiative to `Context`?\n' + UNDER;
  const asks = (summary: string, fields: Partial<FactoryAsk> = {}): FactoryAsk => ask('question-3', {
    kind: 'question', source: 'mcp', expiry_effect: 'no_answer', summary,
    questions: [{ text: summary, options: [], multi_select: false, is_other: true }], ...fields,
  });

  it.each([
    ['an ask_user question', asks(LONG)],
    ['a Codex · MindsHub question', asks(LONG, { source: 'engine', harness: 'codex_engine' })],
    ["a Claude Code agent's own question", claudeQuestion({ questions: [{ ...checks, text: LONG }] })],
    ["a Library page's question", asks(LONG, { source: 'sidecar', page_id: 'pg_1' })],
  ])('reads %s by its first line, as its Needs you row does, and holds the rest', (_label, question) => {
    const headings = askHeadings(question, factory);
    expect(words(headings.question)).toBe('Add this initiative to Context?');
    expect(words(askCardHeading(question, undefined, factory))).toBe('Add this initiative to Context?');
    expect(headings.questionText).toBe(UNDER);
    expect(headings.handoffText).toBeNull();
  });

  it("names Anton over its question's first line", () => {
    const anton = asks(LONG, { source: 'anton_stream', harness: 'anton', conversation_id: 'c1', question_id: 'q1' });
    expect(askHeadings(anton, factory)).toMatchObject({
      question: 'Anton asks: Add this initiative to Context?', anton: 'Anton asks: Add this initiative to Context?', questionText: UNDER,
    });
  });

  /* The summary quotes names as they are, and its marks are part of them. */
  const APPROVALS = [
    ['a host and a program', 'send POST to `slack.com`; run `gh`', 'send POST to slack.com; run gh'],
    ['a file named with underscores', 'delete_file on github (path="src/__init__.py")', 'delete_file on github (path="src/__init__.py")'],
    ['a folder named with underscores', 'delete_file on github (path="src/__tests__/cart.test.ts")', 'delete_file on github (path="src/__tests__/cart.test.ts")'],
    ['a name that reads as a link', 'click button "Delete [all](forever)" on `app.example.test`', 'click button "Delete [all](forever)" on app.example.test'],
    ['a title with emphasis', 'publish "**Draft** _plan_"', 'publish "**Draft** _plan_"'],
    ['a list mark', '- run `gh`', '- run gh'],
    ["a card's own Markdown", '**Launch the live app?**\n\nIt runs `npm start`.', 'Launch the live app?'],
  ] as const;
  const approval = (summary: string, fields: Partial<FactoryAsk> = {}) => asks(summary, {
    source: 'anton_stream', harness: 'anton', conversation_id: 'c1', question_id: 'q1', expiry_effect: 'deny', ...fields,
  });

  it.each(APPROVALS)("names %s in an approval as it is, without its backticks", (_label, summary, heading) => {
    expect(askHeadings(approval(summary), factory).anton).toBe('Anton asks: ' + heading);
  });

  it.each(APPROVALS)("names %s in End agent's confirm and the Done dialog as the approval's heading does", (_label, summary, heading) => {
    expect(words(closeCheckAskLine({ kind: 'question', summary }, agents))).toBe(heading);
    expect(words(closeCheckAskLine({ summary }, agents))).toBe(heading);
  });

  it("leaves Anton's question as written", () => {
    expect(askHeadings(approval('Which `db`?', { expiry_effect: 'model_told' }), factory).anton).toBe('Anton asks: Which `db`?');
  });

  it('leaves a one-line question, one with no words, and a count of several as they read', () => {
    for (const text of ['Keep `line breaks` in **every** row?', 'One line.\n', 'TLDR;\n\n---']) {
      expect(askHeadings(asks(text), factory)).toMatchObject({ question: text, questionText: null });
    }
    const several = claudeQuestion({ questions: [{ ...checks, text: LONG }, checks] });
    expect(askHeadings(several, factory)).toMatchObject({ question: '2 questions', questionText: null });
  });

  it("gives an ask that is no question no question text", () => {
    expect(askHeadings(ask('permission-1', { kind: 'permission', summary: LONG }), factory).questionText).toBeNull();
  });

  it("reads a Claude Code agent's own question by its first line in End agent's confirm", () => {
    expect(words(closeCheckAskLine({ kind: 'question', summary: 'AskUserQuestion', question_texts: [LONG] }, agents)))
      .toBe('Add this initiative to Context?');
  });
});
