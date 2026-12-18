import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { FEATURED_EXAMPLES_MODE, TASK_MODES, exampleTakesOwnData } from '../components/taskmodes/taskModes';
import {
  NEXT_STEP,
  RESULT_KIND,
  distinctLinkCount,
  hasEmailConnection,
  hasMarkdownTable,
  newLeadsScheduleFor,
  followUpsScheduleFor,
  followUpsScheduleState,
  FOLLOW_UPS_SCHEDULE_PROMPT,
  NEXT_STEP_PROMPTS,
  nextStepsFor,
  offersNextSteps,
  refreshRequestOf,
  refreshScheduleFor,
  reportScheduleState,
  resultKinds,
  scheduledPromptFor,
} from './nextSteps';

const sampleOf = (modeId, label) => TASK_MODES.find((m) => m.id === modeId).samples.find((s) => s.label === label);
const EXAMPLE_PROMPT = sampleOf('spreadsheet', 'Calculate IRR for investment cash flows').prompt;
const GAME_PROMPT = sampleOf('games', 'Classic snake game').prompt;
const TABLE = '| Month | Total |\n| --- | ---: |\n| Jan | 12 |';
const LINKS = 'Sources: https://a.example/report and https://b.example/data.';
const answer = (over = {}) => ({ role: 'assistant', content: 'Done.', steps: [], ...over });

describe('reading the reply', () => {
  it('finds a Markdown table only with its delimiter row', () => {
    expect(hasMarkdownTable(TABLE)).toBe(true);
    expect(hasMarkdownTable('| a | b |\n| c | d |')).toBe(false);
    expect(hasMarkdownTable('no table here')).toBe(false);
  });

  // Each case is also rendered the way the chat renders Markdown
  // (react-markdown with remark-gfm), so the rule and the renderer agree.
  const renders = (text) => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm] }, text)).includes('<table');
  it.each([
    ['outer pipes', TABLE, true],
    ['no outer pipes', 'Funder | Deadline\n--- | ---\nA | Dec 31', true],
    ['no outer pipes, after prose', 'Here they are.\n\nFunder | Deadline\n--- | ---\nA | Dec 31', true],
    ['one-dash cells and alignment', 'a | b\n:- | -:', true],
    ['a single column', '| Funder |\n| --- |\n| A |', true],
    ['a rule under prose', 'Some notes\n\n---\n\nMore notes', false],
    ['a setext rule under a piped line', 'a | b\n---', false],
    ['a single pipe in prose', 'Pipe it with `a | b` or use a | b.\nThen carry on.', false],
    ['cell counts that differ', 'a | b | c\n--- | ---', false],
    ['a table inside a fenced code block', '```\n| a | b |\n| --- | --- |\n```', false],
    ['a table indented as code', '    | a | b |\n    | --- | --- |', false],
    ['a header indented as code', '    a | b\n--- | ---', false],
    ['a delimiter indented as code', 'a | b\n    --- | ---', false],
    ['a one-cell header over a plain rule', '| a |\n---', false],
    ['a header without pipes over a piped delimiter', 'Title\n|---|', true],
    ['a table after a closed code fence', '```\ncode\n```\n\n| a | b |\n| --- | --- |', true],
    ['a lone delimiter after a blank line', 'Notes\n\n|---|', false],
  ])('%s', (_name, text, expected) => {
    expect(hasMarkdownTable(text)).toBe(expected);
    expect(renders(text)).toBe(expected);
  });

  it('counts distinct links, ignoring trailing punctuation', () => {
    expect(distinctLinkCount('see https://a.example/x, and https://a.example/x.')).toBe(1);
    expect(distinctLinkCount(LINKS)).toBe(2);
    expect(distinctLinkCount(null)).toBe(0);
  });
});

describe('resultKinds', () => {
  it('names an example start only on the turn that answered it', () => {
    expect(resultKinds({ firstUserText: EXAMPLE_PROMPT, isFirstTurn: true, answer: answer() })[0]).toBe(RESULT_KIND.EXAMPLE);
    expect(resultKinds({ firstUserText: EXAMPLE_PROMPT, isFirstTurn: false, answer: answer() })).toEqual([RESULT_KIND.OTHER]);
  });

  it('reads an example sent with a replayed timestamp prefix', () => {
    const replayed = `[2026-11-16 09:14] ${EXAMPLE_PROMPT}`;
    expect(resultKinds({ firstUserText: replayed, isFirstTurn: true, answer: answer() })).toContain(RESULT_KIND.EXAMPLE);
  });

  it('does not treat free text as an example', () => {
    expect(resultKinds({ firstUserText: 'Summarize my notes', isFirstTurn: true, answer: answer() })).toEqual([RESULT_KIND.OTHER]);
  });

  it('names files, artifacts, tables and research in priority order', () => {
    const kinds = resultKinds({
      userMessage: { role: 'user', attachments: [{ id: 'a' }] },
      answer: answer({ content: `${TABLE}\n\n${LINKS}`, artifact: { id: 'x' } }),
    });
    expect(kinds).toEqual([RESULT_KIND.FILE, RESULT_KIND.ARTIFACT, RESULT_KIND.TABLE, RESULT_KIND.RESEARCH]);
  });

  it('needs two different links to call a reply research', () => {
    expect(resultKinds({ answer: answer({ content: 'See https://a.example/one.' }) })).toEqual([RESULT_KIND.OTHER]);
  });

  it('finds an artifact made in a step', () => {
    expect(resultKinds({ answer: answer({ steps: [{ badge: 'Artifact' }] }) })).toEqual([RESULT_KIND.ARTIFACT]);
  });

  it('counts an artifact only when its file was made', () => {
    const step = (fileCount) => ({ badge: 'Artifact', data: { fileCount } });
    expect(resultKinds({ answer: answer({ steps: [step(1)] }) })).toEqual([RESULT_KIND.ARTIFACT]);
    expect(resultKinds({ answer: answer({ steps: [step(0)] }) })).toEqual([RESULT_KIND.OTHER]);
    expect(resultKinds({ answer: answer({ artifact: { id: 'x', fileCount: 0 } }) })).toEqual([RESULT_KIND.OTHER]);
    expect(resultKinds({ answer: answer({ steps: [step(1), step(0)] }) })).toEqual([RESULT_KIND.ARTIFACT]);
  });
});

describe('nextStepsFor', () => {
  const first = { isFirstTurn: true };

  it('offers own data after an example that worked on sample data', () => {
    expect(nextStepsFor({ firstUserText: EXAMPLE_PROMPT, ...first, answer: answer() }))
      .toEqual({ resultKind: RESULT_KIND.EXAMPLE, steps: [NEXT_STEP.OWN_DATA] });
  });

  it('offers own data after a sample-writing work example sent with its mode instruction', () => {
    const contract = sampleOf('spreadsheet', 'Pull key terms out of a contract').prompt;
    expect(nextStepsFor({ firstUserText: `${contract} Also the termination clause.\n\nCreate or analyze a spreadsheet.`, ...first, answer: answer() }).steps)
      .toEqual([NEXT_STEP.OWN_DATA]);
  });

  it('offers nothing of the person\u2019s own after a game, a website or an app example', () => {
    for (const prompt of [
      GAME_PROMPT,
      sampleOf('website', 'Build a portfolio website').prompt,
      sampleOf('apps', 'Build a habit tracker').prompt,
    ]) {
      const result = nextStepsFor({ firstUserText: prompt, ...first, answer: answer({ artifact: { id: 'x' } }) });
      expect(result).toEqual({ resultKind: RESULT_KIND.EXAMPLE, steps: [] });
    }
  });

  it('classifies each entry of the cross-mode Examples list by the mode it comes from', () => {
    const byLabel = Object.fromEntries(FEATURED_EXAMPLES_MODE.samples.map((s) => [s.label, exampleTakesOwnData(s)]));
    expect(byLabel).toMatchObject({
      'Classic snake game': false,
      'Neon falling blocks': false,
      'Build a habit tracker': false,
      'Build a quote or invoice generator': false,
      'Show weekly sales activity via heatmap': true,
      "Draft this week's update from last week's": true,
      'Review what is on my plate this week': true,
    });
    const heatmap = FEATURED_EXAMPLES_MODE.samples.find((s) => s.label === 'Show weekly sales activity via heatmap');
    expect(nextStepsFor({ firstUserText: heatmap.prompt, ...first, answer: answer() }).steps).toEqual([NEXT_STEP.OWN_DATA]);
  });

  it('lets a sample differ from its mode', () => {
    expect(exampleTakesOwnData({ prompt: 'x', ownData: true })).toBe(true);
    expect(exampleTakesOwnData({ prompt: 'x' })).toBe(false);
    expect(exampleTakesOwnData(null)).toBe(false);
  });

  it('offers another file after work on an attached file', () => {
    expect(nextStepsFor({ userMessage: { attachments: [{ id: 'a' }] }, ...first, answer: answer() }).steps)
      .toEqual([NEXT_STEP.ANOTHER_FILE]);
  });

  it('offers a page and a schedule after research or a table answering the first message', () => {
    expect(nextStepsFor({ ...first, answer: answer({ content: TABLE }) }).steps).toEqual([NEXT_STEP.MAKE_PAGE, NEXT_STEP.SCHEDULE]);
    expect(nextStepsFor({ ...first, answer: answer({ content: LINKS }) })).toEqual({
      resultKind: RESULT_KIND.RESEARCH, steps: [NEXT_STEP.MAKE_PAGE, NEXT_STEP.SCHEDULE],
    });
  });

  it('offers only a page after a follow-up, since a schedule could not run it on its own', () => {
    expect(nextStepsFor({ isFirstTurn: false, answer: answer({ content: TABLE }) }).steps).toEqual([NEXT_STEP.MAKE_PAGE]);
  });

  it('offers no schedule when the message carried files, which a schedule cannot attach again', () => {
    const { steps } = nextStepsFor({ userMessage: { attachments: [{ id: 'a' }] }, ...first, answer: answer({ content: TABLE }) });
    expect(steps).toEqual([NEXT_STEP.ANOTHER_FILE, NEXT_STEP.MAKE_PAGE]);
  });

  it('repeats nothing the artifact card already offers', () => {
    expect(nextStepsFor({ ...first, answer: answer({ artifact: { id: 'x' } }) })).toEqual({ resultKind: RESULT_KIND.ARTIFACT, steps: [] });
    expect(nextStepsFor({ ...first, answer: answer({ artifact: { id: 'x' }, content: TABLE }) }).steps).toEqual([]);
  });

  it('offers a page when the file the turn registered was never made', () => {
    const reply = answer({ content: TABLE, steps: [{ badge: 'Artifact', data: { fileCount: 0 } }] });
    expect(nextStepsFor({ ...first, answer: reply }).steps).toContain(NEXT_STEP.MAKE_PAGE);
  });

  it('keeps the steps an artifact card does not cover', () => {
    expect(nextStepsFor({ firstUserText: EXAMPLE_PROMPT, ...first, answer: answer({ artifact: { id: 'x' } }) }).steps)
      .toEqual([NEXT_STEP.OWN_DATA]);
  });

  it('offers own data rather than another file when an example came with files', () => {
    expect(nextStepsFor({
      firstUserText: EXAMPLE_PROMPT, ...first,
      userMessage: { attachments: [{ id: 'a' }] }, answer: answer(),
    }).steps).toEqual([NEXT_STEP.OWN_DATA]);
  });

  it('leaves out what the surface cannot do', () => {
    expect(nextStepsFor({ ...first, answer: answer({ content: TABLE }) }, { canSchedule: false }).steps).toEqual([NEXT_STEP.MAKE_PAGE]);
    expect(nextStepsFor({ userMessage: { attachments: [{ id: 'a' }] }, answer: answer() }, { canAttach: false }).steps).toEqual([]);
    expect(nextStepsFor({ firstUserText: EXAMPLE_PROMPT, ...first, answer: answer() }, { canAttach: false }).steps).toEqual([]);
  });

  it('offers nothing after a plain answer', () => {
    expect(nextStepsFor({ ...first, answer: answer() })).toEqual({ resultKind: RESULT_KIND.OTHER, steps: [] });
  });
});

describe('offersNextSteps', () => {
  const base = { isLatest: true, inFlight: false, answer: answer() };

  it('offers under the latest finished answer', () => {
    expect(offersNextSteps(base)).toBe(true);
  });

  it('offers nothing under an older answer, while a turn runs, or after a failure', () => {
    expect(offersNextSteps({ ...base, isLatest: false })).toBe(false);
    expect(offersNextSteps({ ...base, inFlight: true })).toBe(false);
    expect(offersNextSteps({ ...base, followedByFailure: true })).toBe(false);
  });

  it('offers nothing after an incomplete or empty answer', () => {
    expect(offersNextSteps({ ...base, answer: answer({ incompleteReason: 'round_cap' }) })).toBe(false);
    expect(offersNextSteps({ ...base, answer: answer({ content: '' }) })).toBe(false);
    expect(offersNextSteps({ ...base, answer: answer({ content: '', artifact: { id: 'x' } }) })).toBe(true);
    expect(offersNextSteps({ ...base, answer: answer({ content: '', artifact: { id: 'x', fileCount: 0 } }) })).toBe(false);
    expect(offersNextSteps({ ...base, answer: { role: 'user', content: 'hi' } })).toBe(false);
  });

  it('offers next steps when only the completion check failed to give a verdict, or the reason is unknown', () => {
    expect(offersNextSteps({ ...base, answer: answer({ incompleteReason: 'handback_verifier_failure' }) })).toBe(true);
    expect(offersNextSteps({ ...base, answer: answer({ incompleteReason: 'something_new' }) })).toBe(true);
  });

  it.each(['handback_stuck', 'handback_budget', 'retry_exhausted', 'spend_ceiling', 'time_limit', 'content_filter', 'user_stopped'])(
    'offers nothing when %s left the work unfinished',
    (reason) => {
      expect(offersNextSteps({ ...base, answer: answer({ incompleteReason: reason }) })).toBe(false);
    },
  );

  it('offers nothing while a question waits for an answer', () => {
    const asking = answer({ steps: [{ badge: 'AskUser', data: {} }] });
    const answered = answer({ steps: [{ badge: 'AskUser', data: { answer: { status: 'answered' } } }] });
    expect(offersNextSteps({ ...base, answer: asking })).toBe(false);
    expect(offersNextSteps({ ...base, answer: answered })).toBe(true);
  });
});

describe('scheduledPromptFor', () => {
  it('is the message the answer replied to, without a replay timestamp', () => {
    expect(scheduledPromptFor({ content: '[2026-11-16 09:14] Find this week’s grants ' })).toBe('Find this week’s grants');
    expect(scheduledPromptFor(null)).toBe('');
  });
});

describe('a report that can be kept updated', () => {
  const REPORT_PROMPT = sampleOf('reports', 'A report that updates itself').prompt;
  const reportAnswer = (slug, title = slug) => answer({ steps: [{ badge: 'Artifact', label: title, data: { title, slug } }] });
  const asks = (content, extra = {}) => ({ role: 'user', content, ...extra });
  const made = reportAnswer('euro-rates', 'Euro  rates');
  const turn = { firstUserText: REPORT_PROMPT, isFirstTurn: true, answer: made, refreshRequest: REPORT_PROMPT };

  it('offers to keep it updated or make another, not to swap in own data', () => {
    expect(nextStepsFor(turn).steps).toEqual([NEXT_STEP.KEEP_UPDATED, NEXT_STEP.ANOTHER_TOPIC]);
    expect(nextStepsFor(turn, { canSchedule: false }).steps).toEqual([NEXT_STEP.ANOTHER_TOPIC]);
    expect(nextStepsFor({ ...turn, refreshRequest: '' }).steps).toEqual([]);
  });

  it('offers own data after the analysis and the dashboard, whose data is made up', () => {
    for (const label of ['Find out why sales fell', 'Track monthly KPIs across departments']) {
      const { prompt } = sampleOf('reports', label);
      const refreshRequest = refreshRequestOf([asks(prompt), made], made);
      expect(nextStepsFor({ firstUserText: prompt, isFirstTurn: true, answer: made, refreshRequest }).steps).toEqual([NEXT_STEP.OWN_DATA]);
    }
  });

  it('names the request each report came from, after follow-ups too', () => {
    const BITCOIN = 'Make a report like this one, from public data, about bitcoin';
    const changed = reportAnswer('euro-rates');
    const second = reportAnswer('bitcoin');
    const chat = [asks(REPORT_PROMPT), made, asks('Shorter headline'), changed, asks(BITCOIN), second];
    expect(refreshRequestOf(chat, changed)).toBe(REPORT_PROMPT);
    expect(refreshRequestOf(chat, second)).toBe(BITCOIN);
    const { slug, form } = refreshScheduleFor({ refreshRequest: BITCOIN, answer: second });
    expect(slug).toBe('bitcoin');
    expect(form.prompt).toContain(BITCOIN);
    expect(form.prompt).not.toContain(REPORT_PROMPT);
  });

  it('follows the later request when it turned the same report into another', () => {
    const turned = reportAnswer('euro-rates');
    const chat = [asks(REPORT_PROMPT), made, asks('Make a report like this one, from public data, about bitcoin'), turned];
    expect(refreshRequestOf(chat, turned)).toBe('Make a report like this one, from public data, about bitcoin');
  });

  it('has no request to repeat for another kind of report, files, an unnamed report, or a request not loaded', () => {
    const other = reportAnswer('other');
    expect(refreshRequestOf([asks(REPORT_PROMPT), made, asks('Build a page about my dog'), other], other)).toBe('');
    expect(refreshRequestOf([asks('Make a report like this one, from public data, about this file', { attachments: [{ name: 'a.csv' }] }), other], other)).toBe('');
    expect(refreshRequestOf([asks('Shorter headline'), made], made)).toBe('');
    const unnamed = answer({ artifact: { id: 'x', title: 'No slug' } });
    expect(refreshRequestOf([asks(REPORT_PROMPT), unnamed], unnamed)).toBe('');
    expect(refreshScheduleFor({ refreshRequest: '', answer: made })).toBeNull();
  });

  it('never carries a later request into the run, so nothing is sent again', () => {
    const FRANC = 'Make a report like this one, from public data, about the Swiss franc';
    const EMAIL = 'Publish it and email the link to my manager';
    const last = reportAnswer('franc');
    const chat = [asks(FRANC), reportAnswer('franc'), asks('Change it to the Norwegian krone'), reportAnswer('franc'), asks(EMAIL), last];
    const { prompt } = refreshScheduleFor({ refreshRequest: refreshRequestOf(chat, last), answer: last }).form;
    expect(prompt).toContain(FRANC);
    expect(prompt).not.toContain(EMAIL);
    expect(prompt).not.toContain('krone');
    expect(prompt).toContain('Keep the subject it has now');
    expect(prompt).toContain("don't email, message or share it");
  });

  it('is not offered once the person changed the report with their own file', () => {
    const file = { attachments: [{ name: 'mine.csv' }] };
    const last = reportAnswer('euro-rates');
    expect(refreshRequestOf([asks(REPORT_PROMPT), made, asks('Use these numbers', file), last], last)).toBe('');
    expect(refreshRequestOf([asks(REPORT_PROMPT), made, asks('Here is my file', file), answer(), asks('Use it in the report'), last], last)).toBe('');
    expect(refreshRequestOf([asks(REPORT_PROMPT), made, asks('Use these numbers', file), last, asks('Shorter headline'), last], last)).toBe('');
  });

  it('finds the request past a question the agent asked first, and not past a finished answer', () => {
    const CRYPTO = 'Make a report like this one, from public data, about crypto';
    const last = reportAnswer('crypto');
    expect(refreshRequestOf([asks(CRYPTO), answer({ content: 'Which coins?' }), asks('Bitcoin and ether'), last], last)).toBe(CRYPTO);
    expect(refreshRequestOf([asks(CRYPTO), asks('Bitcoin and ether'), last], last)).toBe(CRYPTO);
    expect(refreshRequestOf([asks(CRYPTO), answer({ content: "I couldn't find any data." }), asks('Build a page about my dog'), last], last)).toBe('');
  });

  it('knows a report has a schedule by its slug, active first, then one to resume', () => {
    const at = (state, slug = 'euro') => ({ state, prompt: `Update the artifact "E" (slug: ${slug}) now` });
    expect(reportScheduleState([at('paused'), at('active')], 'euro')).toBe('active');
    expect(reportScheduleState([at('auto_paused')], 'euro')).toBe('paused');
    expect(reportScheduleState([at('done'), at('missed'), at('active', 'euro-2')], 'euro')).toBeNull();
    expect(reportScheduleState(null, 'euro')).toBeNull();
  });

  it('starts the form on Mondays at 8:00 with a message that updates that same report', () => {
    const { slug, form } = refreshScheduleFor({ refreshRequest: REPORT_PROMPT, answer: made });
    expect(slug).toBe('euro-rates');
    expect(form).toMatchObject({ title: 'Euro rates', cadence: 'weekly', time: '08:00', days: [1] });
    expect(form.prompt).toContain('"Euro rates" (slug: euro-rates)');
    expect(form.prompt).toContain("don't create a new artifact");
    expect(form.prompt).toContain(REPORT_PROMPT);
  });
});

describe("email examples, then the person's own email", () => {
  const emailPrompt = (label) => sampleOf('email', label).prompt;
  const page = (slug) => answer({ steps: [{ badge: 'Artifact', label: slug, data: { title: slug, slug } }] });
  const asks = (content) => ({ role: 'user', content });
  const OWN_LEADS = `${NEXT_STEP_PROMPTS[NEXT_STEP.FOR_WHAT_I_SELL]}a booking tool for dental clinics`;
  const OWN_LAUNCH = `${NEXT_STEP_PROMPTS[NEXT_STEP.FOR_MY_PRODUCT]}a tea subscription`;
  const first = (prompt) => ({ firstUserText: prompt, userMessage: asks(prompt), isFirstTurn: true, answer: page('example') });
  const later = (prompt, made = page('mine')) => ({ firstUserText: emailPrompt('Find new leads and write the first email'), userMessage: asks(prompt), answer: made });

  it("offers the person's own version after each example, with nothing to attach", () => {
    expect(nextStepsFor(first(emailPrompt('Find new leads and write the first email'))).steps).toEqual([NEXT_STEP.FOR_WHAT_I_SELL]);
    expect(nextStepsFor(first(emailPrompt('Write a product launch in four emails'))).steps).toEqual([NEXT_STEP.FOR_MY_PRODUCT]);
    expect(nextStepsFor(first(emailPrompt('Find the emails nobody answered'))).steps).toEqual([NEXT_STEP.WITH_MY_EMAIL]);
  });

  it('puts the own-version steps in the box to finish, and keeps the email steps to drafts', () => {
    expect(NEXT_STEP_PROMPTS[NEXT_STEP.FOR_WHAT_I_SELL]).toMatch(/ $/);
    expect(NEXT_STEP_PROMPTS[NEXT_STEP.FOR_MY_PRODUCT]).toMatch(/ $/);
    for (const step of [NEXT_STEP.WITH_MY_EMAIL, NEXT_STEP.SAVE_DRAFTS]) {
      expect(NEXT_STEP_PROMPTS[step]).toMatch(/draft/);
      expect(NEXT_STEP_PROMPTS[step]).toMatch(/Don't send/);
    }
  });

  it("after the person's own leads, offers drafts and new leads every weekday", () => {
    expect(nextStepsFor(later(OWN_LEADS)).steps).toEqual([NEXT_STEP.SAVE_DRAFTS, NEXT_STEP.NEW_LEADS]);
    expect(nextStepsFor(later(OWN_LEADS), { canSchedule: false }).steps).toEqual([NEXT_STEP.SAVE_DRAFTS]);
    // No page to add to: nothing to schedule.
    expect(nextStepsFor(later(OWN_LEADS, answer())).steps).toEqual([NEXT_STEP.SAVE_DRAFTS]);
  });

  it("after the person's own launch, offers drafts only", () => {
    expect(nextStepsFor(later(OWN_LAUNCH)).steps).toEqual([NEXT_STEP.SAVE_DRAFTS]);
  });

  it('offers nothing of this kind for other follow-ups in an email chat', () => {
    expect(nextStepsFor(later('Make the emails shorter')).steps).toEqual([]);
  });

  it("adds new leads to the same page on weekdays, from the person's own request, contacting no one", () => {
    const { slug, form } = newLeadsScheduleFor({ userMessage: asks(OWN_LEADS), answer: page('dental-leads') });
    expect(slug).toBe('dental-leads');
    expect(form).toMatchObject({ cadence: 'weekdays', time: '08:00', title: 'dental-leads' });
    expect(form.prompt).toContain('(slug: dental-leads)');
    expect(form.prompt).toContain(OWN_LEADS);
    expect(form.prompt).toMatch(/leave out any it already lists/);
    // A run starts without the chat, so it can't lean on the example.
    expect(form.prompt).toMatch(/companies from public news that could buy what this request sells/);
    expect(form.prompt).toMatch(/don't send, email, message or share anything, even if that request asks for it/);
    expect(newLeadsScheduleFor({ userMessage: asks(OWN_LAUNCH), answer: page('launch') })).toBeNull();
    expect(newLeadsScheduleFor({ userMessage: asks(OWN_LEADS), answer: answer() })).toBeNull();
  });

  it('after follow-ups done on their own email, offers the same check every weekday morning', () => {
    const own = { firstUserText: emailPrompt('Find the emails nobody answered'), userMessage: asks(NEXT_STEP_PROMPTS[NEXT_STEP.WITH_MY_EMAIL]), answer: answer() };
    expect(nextStepsFor(own).steps).toEqual([NEXT_STEP.FOLLOW_UPS_WEEKDAYS]);
    expect(nextStepsFor(own, { canSchedule: false }).steps).toEqual([]);
    // Not after the example itself, nor after another request in that chat.
    expect(nextStepsFor(first(emailPrompt('Find the emails nobody answered'))).steps).not.toContain(NEXT_STEP.FOLLOW_UPS_WEEKDAYS);
    expect(nextStepsFor({ ...own, userMessage: asks('Make them shorter') }).steps).toEqual([]);
  });

  it('checks the email on weekdays at 8:00, saving drafts only and never a second one per thread', () => {
    const { slug, form } = followUpsScheduleFor({ userMessage: asks(NEXT_STEP_PROMPTS[NEXT_STEP.WITH_MY_EMAIL]) });
    expect(slug).toBeNull();
    expect(form).toMatchObject({ cadence: 'weekdays', time: '08:00', prompt: FOLLOW_UPS_SCHEDULE_PROMPT });
    expect(form.prompt).toMatch(/draft reply in that thread/);
    expect(form.prompt).toMatch(/already has a draft reply/);
    expect(form.prompt).toMatch(/Never send an email/);
    // A run starts without the chat, so it can't lean on "the same way".
    expect(form.prompt).not.toMatch(/the same way|the sample/);
    expect(followUpsScheduleFor({ userMessage: asks('Make them shorter') })).toBeNull();
  });

  it('finds a weekday follow-ups schedule already there, so a second is not offered', () => {
    const one = (state, prompt = FOLLOW_UPS_SCHEDULE_PROMPT) => [{ id: 's', state, prompt }];
    expect(followUpsScheduleState(one('active'))).toBe('active');
    expect(followUpsScheduleState(one('paused'))).toBe('paused');
    expect(followUpsScheduleState(one('auto_paused'))).toBe('paused');
    expect(followUpsScheduleState(one('active', 'Something else'))).toBeNull();
    expect(followUpsScheduleState([])).toBeNull();
  });

  it("counts Gmail or Outlook as the person's email, and nothing else", () => {
    expect(hasEmailConnection([{ engine: 'gmail', name: 'gmail' }])).toBe(true);
    expect(hasEmailConnection([{ engine: 'outlook', name: 'work' }])).toBe(true);
    expect(hasEmailConnection([{ engine: 'slack', name: 's' }, { engine: 'mailchimp', name: 'm' }])).toBe(false);
    expect(hasEmailConnection(null)).toBe(false);
    // Someone else's, or the organization's, is not where their drafts go.
    expect(hasEmailConnection([{ engine: 'gmail', name: 'team', shared: true, managed: true }])).toBe(false);
    // Their own mailbox that they shared stays theirs.
    expect(hasEmailConnection([{ engine: 'gmail', name: 'mine', shared: true, managed: false }])).toBe(true);
    expect(hasEmailConnection([{ engine: 'gmail', name: 'org', managed: true }])).toBe(false);
    // One that has to be signed in again doesn't count until it is.
    expect(hasEmailConnection([{ engine: 'gmail', name: 'gmail', status: 'needs_reconnect' }])).toBe(false);
    expect(hasEmailConnection([{ engine: 'outlook', name: 'work', status: 'missing' }])).toBe(false);
    expect(hasEmailConnection([{ engine: 'gmail', name: 'gmail', status: 'connected' }])).toBe(true);
  });

  it("offers no email step where the person can't connect an email", () => {
    const followups = first(emailPrompt('Find the emails nobody answered'));
    expect(nextStepsFor(followups, { canEmail: false }).steps).toEqual([]);
    expect(nextStepsFor(later(OWN_LEADS), { canEmail: false }).steps).toEqual([NEXT_STEP.NEW_LEADS]);
  });
});
