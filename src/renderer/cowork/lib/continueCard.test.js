import { afterEach, describe, expect, it } from 'vitest';
import {
  CONTINUE_MAX_AGE_DAYS,
  CONTINUE_STATE,
  CONTINUE_STEP,
  answerExcerpt,
  canRunNextStep,
  continueCardFor,
  continuePromptFor,
  continueTextToAdd,
  pickContinueTask,
  readDismissedContinueId,
  writeDismissedContinueId,
} from './continueCard';
import { NEXT_STEP, NEXT_STEP_PROMPTS } from './nextSteps';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 24 * 60 * 60 * 1000).toISOString();

const task = (id, updatedAt, extra = {}) => ({ id, title: `Task ${id}`, updatedAt, messages: [], messagesStatus: 'loaded', ...extra });

const user = (content, extra = {}) => ({ role: 'user', content, ...extra });
const answer = (content, extra = {}) => ({ role: 'assistant', content, steps: [], ...extra });
const loaded = (messages, extra = {}) => task('t1', daysAgo(1), { messages, ...extra });

describe('pickContinueTask', () => {
  it('picks the most recently active task', () => {
    const tasks = [task('old', daysAgo(3)), task('new', daysAgo(1)), task('mid', daysAgo(2))];
    expect(pickContinueTask(tasks, { now: NOW })?.id).toBe('new');
  });

  it('skips scheduled runs and Code tasks, which the person did not start here', () => {
    const tasks = [
      task('mine', daysAgo(2)),
      task('run', daysAgo(0.1), { scheduledId: 'sched-1' }),
      task('code', daysAgo(0.2), { harness: 'claude-code' }),
    ];
    expect(pickContinueTask(tasks, { now: NOW })?.id).toBe('mine');
  });

  it('shows nothing for an account with no tasks', () => {
    expect(pickContinueTask([], { now: NOW })).toBeNull();
    expect(pickContinueTask(undefined, { now: NOW })).toBeNull();
  });

  it(`shows a task up to ${CONTINUE_MAX_AGE_DAYS} days old, and nothing older`, () => {
    expect(pickContinueTask([task('a', daysAgo(6))], { now: NOW })?.id).toBe('a');
    expect(pickContinueTask([task('a', daysAgo(CONTINUE_MAX_AGE_DAYS - 0.5))], { now: NOW })?.id).toBe('a');
    expect(pickContinueTask([task('a', daysAgo(CONTINUE_MAX_AGE_DAYS + 0.5))], { now: NOW })).toBeNull();
    expect(pickContinueTask([task('a', daysAgo(30))], { now: NOW })).toBeNull();
  });

  it('gives way to the Active list while the last task runs, here or on the server', () => {
    const tasks = [task('run', daysAgo(0.1), { status: 'active' }), task('older', daysAgo(1))];
    expect(pickContinueTask(tasks, { now: NOW })).toBeNull();
    const remote = [task('run', daysAgo(0.1)), task('older', daysAgo(1))];
    expect(pickContinueTask(remote, { now: NOW, inFlight: new Set(['run']) })).toBeNull();
  });

  it('is for coming back: a task touched in the last hour gets no card', () => {
    expect(pickContinueTask([task('a', daysAgo(1)), task('justNow', daysAgo(0.01))], { now: NOW })).toBeNull();
    expect(pickContinueTask([task('a', daysAgo(0.05))], { now: NOW })?.id).toBe('a');
  });

  it('stays dismissed for that task, and comes back for the next one', () => {
    const tasks = [task('a', daysAgo(2)), task('b', daysAgo(1))];
    expect(pickContinueTask(tasks, { now: NOW, dismissedId: 'b' })).toBeNull();
    const next = [...tasks, task('c', daysAgo(0.5))];
    expect(pickContinueTask(next, { now: NOW, dismissedId: 'b' })?.id).toBe('c');
  });
});

describe('continueCardFor', () => {
  it('waits for the transcript to load', () => {
    expect(continueCardFor(loaded([user('hi'), answer('hello')], { messagesStatus: 'loading' }))).toBeNull();
  });

  it('names the artifact a task made and offers to share it', () => {
    const card = continueCardFor(loaded([
      user('Compare three CRM tools'),
      answer('Here is the comparison.', { steps: [{ badge: 'Artifact', label: 'Writing', data: { title: 'CRM comparison' } }] }),
    ]));
    expect(card).toMatchObject({ state: CONTINUE_STATE.ARTIFACT, artifactTitle: 'CRM comparison', step: CONTINUE_STEP.SHARE });
  });

  it('reads the artifact on the message too', () => {
    const card = continueCardFor(loaded([user('x'), answer('', { artifact: { title: 'Q3 deck' } })]));
    expect(card).toMatchObject({ state: CONTINUE_STATE.ARTIFACT, artifactTitle: 'Q3 deck' });
  });

  it('offers the step the chat offers under that answer when there is one', () => {
    const card = continueCardFor(loaded([
      user('Find coworking spaces'),
      answer('| Name | Price |\n| --- | --- |\n| A | $20 |'),
    ]));
    expect(card).toMatchObject({ state: CONTINUE_STATE.ANSWER, step: NEXT_STEP.MAKE_PAGE, resultKind: 'table' });
  });

  it('falls back to Keep going after a plain answer, with its start as the excerpt', () => {
    const card = continueCardFor(loaded([user('Draft a reply'), answer('## Draft\n\nHere is a **short** reply you can send.')]));
    expect(card).toMatchObject({ state: CONTINUE_STATE.ANSWER, step: CONTINUE_STEP.KEEP_GOING, excerpt: 'Draft Here is a short reply you can send.' });
  });

  it('shows the question Cowork is waiting on', () => {
    const card = continueCardFor(loaded([
      user('Plan an offsite'),
      answer('', { steps: [{ badge: 'AskUser', data: { question_id: 'ask:1', prompt: 'What budget per person?' } }] }),
    ]));
    expect(card).toMatchObject({ state: CONTINUE_STATE.QUESTION, excerpt: 'What budget per person?', step: CONTINUE_STEP.ANSWER });
  });

  it('shows a question that timed out as still waiting, since it can still be answered', () => {
    const card = continueCardFor(loaded([
      user('Plan a dinner'),
      answer('I asked about the budget and stopped here.', {
        incompleteReason: 'question_unanswered',
        steps: [{ badge: 'AskUser', data: { question_id: 'ask:1', prompt: 'What budget?', answer: { status: 'timeout' } } }],
      }),
    ]));
    expect(card).toMatchObject({ state: CONTINUE_STATE.QUESTION, excerpt: 'What budget?', step: CONTINUE_STEP.ANSWER });
  });

  it('only an ask: question counts as waiting, as in the chat', () => {
    for (const id of ['write:1', 'limit:1']) {
      const card = continueCardFor(loaded([
        user('Do the thing'),
        answer('Done.', { steps: [{ badge: 'AskUser', data: { question_id: id, prompt: 'Allow?' } }] }),
      ]));
      expect(card.state).not.toBe(CONTINUE_STATE.QUESTION);
    }
  });

  it('treats an answered question as a finished turn', () => {
    const card = continueCardFor(loaded([
      user('Plan an offsite'),
      answer('Done, here is the plan.', { steps: [{ badge: 'AskUser', data: { prompt: 'Budget?', answer: '$500' } }] }),
    ]));
    expect(card.state).toBe(CONTINUE_STATE.ANSWER);
  });

  it('offers to pick up a task the person stopped', () => {
    const card = continueCardFor(loaded([user('Build a dashboard'), answer('Halfway', { incompleteReason: 'user_stopped' })]));
    expect(card).toMatchObject({ state: CONTINUE_STATE.STOPPED, step: CONTINUE_STEP.RESUME });
  });

  it('offers to try again after a task that did not finish', () => {
    const errored = continueCardFor(loaded([user('Build a dashboard'), answer('Working'), { role: 'error', content: 'dropped' }]));
    expect(errored).toMatchObject({ state: CONTINUE_STATE.FAILED, step: CONTINUE_STEP.RETRY });
    const capped = continueCardFor(loaded([user('Build a dashboard'), answer('Partial', { incompleteReason: 'round_cap' })]));
    expect(capped.state).toBe(CONTINUE_STATE.FAILED);
    const noAnswer = continueCardFor(loaded([user('Build a dashboard')]));
    expect(noAnswer.state).toBe(CONTINUE_STATE.FAILED);
  });

  it('a later message with no answer is a turn that did not finish, not the earlier result', () => {
    const card = continueCardFor(loaded([user('a'), answer('done'), user('now more')]));
    expect(card.state).toBe(CONTINUE_STATE.FAILED);
  });

  it('waits for the usage read rather than offer a step it may take back', () => {
    expect(continueCardFor(loaded([user('x'), answer('plain')]), { canRun: null })).toBeNull();
  });

  it('offers no step the person cannot run, whatever the task ended with', () => {
    const cases = [
      [user('x'), answer('ok', { steps: [{ badge: 'Artifact', data: { title: 'P' } }] })],
      [user('x'), answer('plain')],
      [user('x'), answer('', { incompleteReason: 'user_stopped' })],
      [user('x'), answer('w'), { role: 'error' }],
      [user('x'), answer('', { steps: [{ badge: 'AskUser', data: { question_id: 'ask:1', prompt: 'Budget?' } }] })],
    ];
    for (const messages of cases) {
      expect(continueCardFor(loaded(messages), { canRun: false }).step).toBeNull();
    }
  });
});

describe('continuePromptFor', () => {
  it('leaves text only for steps that start a turn', () => {
    expect(continuePromptFor(NEXT_STEP.MAKE_PAGE)).toBe(NEXT_STEP_PROMPTS[NEXT_STEP.MAKE_PAGE]);
    expect(continuePromptFor(CONTINUE_STEP.RESUME)).toBeTruthy();
    expect(continuePromptFor(CONTINUE_STEP.RETRY)).toBeTruthy();
    expect(continuePromptFor(CONTINUE_STEP.KEEP_GOING)).toBe('');
    expect(continuePromptFor(CONTINUE_STEP.ANSWER)).toBe('');
    expect(continuePromptFor(CONTINUE_STEP.SHARE)).toBe('');
  });
});

describe('continueTextToAdd', () => {
  const page = NEXT_STEP_PROMPTS[NEXT_STEP.MAKE_PAGE];

  it('adds the step once, however often it is clicked', () => {
    expect(continueTextToAdd(NEXT_STEP.MAKE_PAGE, '')).toBe(page);
    expect(continueTextToAdd(NEXT_STEP.MAKE_PAGE, page)).toBe('');
    expect(continueTextToAdd(NEXT_STEP.MAKE_PAGE, `my notes\n${page}`)).toBe('');
  });

  it('adds it after a draft that holds something else, and nothing for steps without text', () => {
    expect(continueTextToAdd(NEXT_STEP.MAKE_PAGE, 'my notes')).toBe(page);
    expect(continueTextToAdd(CONTINUE_STEP.KEEP_GOING, '')).toBe('');
  });
});

describe('canRunNextStep', () => {
  const spent = { reachable: true, freeTokens: { limit: 100, remaining: 0 }, balance: { usd: 0 } };

  it('says no only when the free allowance is known to be spent and the balance cannot pay', () => {
    expect(canRunNextStep(spent)).toBe(false);
    expect(canRunNextStep({ ...spent, balance: { usd: 5 } })).toBe(true);
    expect(canRunNextStep({ ...spent, freeTokens: { limit: 100, remaining: 40 } })).toBe(true);
  });

  it('lets an organization member whose wallet can pay keep the step', () => {
    // A member can't read billing details: no balance, only the wallet's own yes.
    const member = { reachable: true, freeTokens: { limit: 100, remaining: 0 }, balance: null, walletCanConsume: true };
    expect(canRunNextStep(member)).toBe(true);
    expect(canRunNextStep({ ...member, walletCanConsume: false })).toBe(false);
  });

  it('never hides a step on a figure that cannot be read', () => {
    expect(canRunNextStep({ reachable: false })).toBe(true);
  });

  it('is not known until the first usage read answers', () => {
    expect(canRunNextStep(null)).toBeNull();
  });
});

describe('answerExcerpt', () => {
  it('skips table rows, which read as cells run together', () => {
    expect(answerExcerpt('| App | Price |\n| --- | --- |\n| A | Free |\n\nPick A for a simple setup.')).toBe('Pick A for a simple setup.');
    expect(answerExcerpt('App | Price\n--- | ---\nA | Free')).toBe('');
  });

  it('drops Markdown and code, and cuts long answers', () => {
    expect(answerExcerpt('See [the site](https://x.example) and `code`\n\n```js\nx\n```')).toBe('See the site and code');
    expect(answerExcerpt('a'.repeat(300)).endsWith('…')).toBe(true);
  });
});

describe('dismissal storage', () => {
  afterEach(() => window.localStorage.clear());

  it('remembers the dismissed task on this device', () => {
    expect(readDismissedContinueId()).toBeNull();
    writeDismissedContinueId('t-9');
    expect(readDismissedContinueId()).toBe('t-9');
  });
});
