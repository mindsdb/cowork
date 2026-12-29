import { describe, expect, it } from 'vitest';
import {
  FINISHED_MAX,
  FINISHED_MAX_AGE_DAYS,
  FINISHED_STATE,
  answerExcerpt,
  finishedSummary,
  forgetContinueCard,
  pickFinishedTasks,
  sidebarFinishedMarks,
  touchedAtTurnEnd,
} from './finishedTasks';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 24 * 60 * 60 * 1000).toISOString();

const task = (id, updatedAt, extra = {}) => ({ id, title: `Task ${id}`, updatedAt, status: 'idle', messages: [], messagesStatus: 'loaded', ...extra });

const user = (content, extra = {}) => ({ role: 'user', content, ...extra });
const answer = (content, extra = {}) => ({ role: 'assistant', content, steps: [], ...extra });
const loaded = (messages, extra = {}) => task('t1', daysAgo(1), { messages, ...extra });
const ids = (tasks) => tasks.map((t) => t.id);

it('advances the task even when the server clock is ahead', () => {
  const ahead = daysAgo(-1);
  expect(Date.parse(touchedAtTurnEnd(task('t1', ahead), NOW).updatedAt)).toBeGreaterThan(Date.parse(ahead));
});

describe('pickFinishedTasks', () => {
  it('lists the finished tasks newest first', () => {
    const tasks = [task('old', daysAgo(3)), task('new', daysAgo(1)), task('mid', daysAgo(2))];
    expect(ids(pickFinishedTasks(tasks, { now: NOW }))).toEqual(['new', 'mid', 'old']);
  });

  it(`lists at most ${FINISHED_MAX}`, () => {
    const tasks = Array.from({ length: FINISHED_MAX + 2 }, (_, i) => task(`t${i}`, daysAgo(i + 1)));
    expect(pickFinishedTasks(tasks, { now: NOW })).toHaveLength(FINISHED_MAX);
  });

  it('skips scheduled runs and Code tasks, which the person did not start here', () => {
    const tasks = [
      task('mine', daysAgo(2)),
      task('run', daysAgo(0.1), { scheduledId: 'sched-1' }),
      task('code', daysAgo(0.2), { harness: 'claude-code' }),
    ];
    expect(ids(pickFinishedTasks(tasks, { now: NOW }))).toEqual(['mine']);
  });

  it('leaves running tasks to the running rows, here or on the server', () => {
    const tasks = [task('running', daysAgo(0.1), { status: 'active' }), task('streaming', daysAgo(0.2)), task('done', daysAgo(1))];
    expect(ids(pickFinishedTasks(tasks, { now: NOW, inFlight: new Set(['streaming']) }))).toEqual(['done']);
  });

  it(`lists a task up to ${FINISHED_MAX_AGE_DAYS} days old, and nothing older`, () => {
    const tasks = [task('recent', daysAgo(FINISHED_MAX_AGE_DAYS - 1)), task('stale', daysAgo(FINISHED_MAX_AGE_DAYS + 1))];
    expect(ids(pickFinishedTasks(tasks, { now: NOW }))).toEqual(['recent']);
  });

  it('keeps old unseen sidebar tasks while Home still applies its age limit', () => {
    const tasks = [task('old', daysAgo(30)), task('seen', daysAgo(31))];
    const options = { now: NOW, isUnseen: (t) => t.id !== 'seen' };
    expect(pickFinishedTasks(tasks, options)).toEqual([]);
    expect(ids(pickFinishedTasks(tasks, { ...options, maxAgeDays: Infinity }))).toEqual(['old']);
  });

  /* ENG-5106: the Continue card hid a task only while it ran, for an hour
     after it was touched, or once dismissed, so opening it changed nothing
     and it came back on every visit to Home. */
  it('lists a task that just finished, and drops it once the person has seen it', () => {
    const tasks = [task('just', daysAgo(0.001)), task('seen', daysAgo(1))];
    const isUnseen = (t) => t.id !== 'seen';
    expect(ids(pickFinishedTasks(tasks, { now: NOW, isUnseen }))).toEqual(['just']);
  });

  it('lists nothing for an account with no tasks', () => {
    expect(pickFinishedTasks([], { now: NOW })).toEqual([]);
    expect(pickFinishedTasks(undefined, { now: NOW })).toEqual([]);
  });
});

describe('finishedSummary', () => {
  it('waits for the transcript to load', () => {
    expect(finishedSummary(loaded([user('hi'), answer('hello')], { messagesStatus: 'loading' }))).toBeNull();
  });

  it('names the artifact a task made', () => {
    const summary = finishedSummary(loaded([
      user('Compare three CRM tools'),
      answer('Here is the comparison.', { steps: [{ badge: 'Artifact', label: 'Writing', data: { title: 'CRM comparison' } }] }),
    ]));
    expect(summary).toEqual({ state: FINISHED_STATE.ARTIFACT, artifactTitle: 'CRM comparison', excerpt: '' });
  });

  it('reads the artifact on the message too', () => {
    const summary = finishedSummary(loaded([user('x'), answer('', { artifact: { title: 'Q3 deck' } })]));
    expect(summary).toMatchObject({ state: FINISHED_STATE.ARTIFACT, artifactTitle: 'Q3 deck' });
  });

  it('gives the start of a plain answer', () => {
    const summary = finishedSummary(loaded([user('Draft a reply'), answer('## Draft\n\nHere is a **short** reply you can send.')]));
    expect(summary).toMatchObject({ state: FINISHED_STATE.ANSWER, excerpt: 'Draft Here is a short reply you can send.' });
  });

  it('says Cowork is waiting on a question, a timed-out one too, since it can still be answered', () => {
    const waiting = finishedSummary(loaded([
      user('Plan an offsite'),
      answer('', { steps: [{ badge: 'AskUser', data: { question_id: 'ask:1', prompt: 'What budget per person?' } }] }),
    ]));
    expect(waiting).toMatchObject({ state: FINISHED_STATE.QUESTION, excerpt: 'What budget per person?' });
    const timedOut = finishedSummary(loaded([
      user('Plan a dinner'),
      answer('I asked about the budget and stopped here.', {
        incompleteReason: 'question_unanswered',
        steps: [{ badge: 'AskUser', data: { question_id: 'ask:1', prompt: 'What budget?', answer: { status: 'timeout' } } }],
      }),
    ]));
    expect(timedOut.state).toBe(FINISHED_STATE.QUESTION);
  });

  it('only an unanswered ask: question counts as waiting, as in the chat', () => {
    for (const id of ['write:1', 'limit:1']) {
      const summary = finishedSummary(loaded([
        user('Do the thing'),
        answer('Done.', { steps: [{ badge: 'AskUser', data: { question_id: id, prompt: 'Allow?' } }] }),
      ]));
      expect(summary.state).not.toBe(FINISHED_STATE.QUESTION);
    }
    const answered = finishedSummary(loaded([
      user('Plan an offsite'),
      answer('Done, here is the plan.', { steps: [{ badge: 'AskUser', data: { prompt: 'Budget?', answer: '$500' } }] }),
    ]));
    expect(answered.state).toBe(FINISHED_STATE.ANSWER);
  });

  it('says the person stopped the task', () => {
    const summary = finishedSummary(loaded([user('Build a dashboard'), answer('Halfway', { incompleteReason: 'user_stopped' })]));
    expect(summary.state).toBe(FINISHED_STATE.STOPPED);
  });

  it.each(['handback_stuck', 'handback_verifier_failure', 'handback_budget', 'retry_exhausted', 'something_new'])(
    'shows the answer, not "did not finish", when %s ended it',
    (reason) => {
      const summary = finishedSummary(loaded([user('Rebuild the page'), answer('The rebuild was applied.', { incompleteReason: reason })]));
      expect(summary).toMatchObject({ state: FINISHED_STATE.ANSWER, excerpt: 'The rebuild was applied.' });
    },
  );

  it.each(['handback_stuck', 'handback_verifier_failure', 'handback_budget', 'retry_exhausted', 'something_new'])(
    'says the task did not finish when %s ended it with no answer',
    (reason) => {
      expect(finishedSummary(loaded([user('Rebuild the page'), answer('', { incompleteReason: reason })])).state).toBe(FINISHED_STATE.FAILED);
      expect(finishedSummary(loaded([user('Rebuild the page'), answer('  \n', { incompleteReason: reason })])).state).toBe(FINISHED_STATE.FAILED);
    },
  );

  it('names what an internally stopped task made', () => {
    const summary = finishedSummary(loaded([
      user('Rebuild the page'),
      answer('Built it.', { incompleteReason: 'handback_stuck', artifact: { id: 'a1', title: 'Landing page' } }),
    ]));
    expect(summary.state).toBe(FINISHED_STATE.ARTIFACT);
  });

  describe('an artifact that was registered but never written', () => {
    const card = (title, fileCount) => ({ badge: 'Artifact', label: title, data: { title, fileCount } });
    const said = "The PNG wasn't created: Graphviz isn't available here.";

    it.each([undefined, 'handback_stuck'])('shows the answer, not a file (stop reason: %s)', (incompleteReason) => {
      const onStep = answer(said, { incompleteReason, steps: [card('Graphviz digraph', 0)] });
      const onMessage = answer(said, { incompleteReason, artifact: { title: 'Graphviz digraph', fileCount: 0 } });
      for (const reply of [onStep, onMessage]) {
        expect(finishedSummary(loaded([user('Draw it'), reply])))
          .toEqual({ state: FINISHED_STATE.ANSWER, artifactTitle: '', excerpt: said });
      }
    });

    it.each([undefined, 'handback_stuck'])('says the task did not finish when there is no answer either (stop reason: %s)', (incompleteReason) => {
      const onStep = answer('', { incompleteReason, steps: [card('Graphviz digraph', 0)] });
      const onMessage = answer('', { incompleteReason, artifact: { title: 'Graphviz digraph', fileCount: 0 } });
      for (const reply of [onStep, onMessage]) {
        expect(finishedSummary(loaded([user('Draw it'), reply])).state).toBe(FINISHED_STATE.FAILED);
      }
    });

    it('still says the person stopped it', () => {
      const reply = answer('', { incompleteReason: 'user_stopped', steps: [card('Graphviz digraph', 0)] });
      expect(finishedSummary(loaded([user('Draw it'), reply])).state).toBe(FINISHED_STATE.STOPPED);
    });

    it('names the file that was made when another was not', () => {
      const reply = answer('Made one of the two.', { steps: [card('Report', 1), card('Chart', 0)] });
      expect(finishedSummary(loaded([user('Make both'), reply])))
        .toMatchObject({ state: FINISHED_STATE.ARTIFACT, artifactTitle: 'Report' });
    });
  });

  it('says the task did not finish', () => {
    expect(finishedSummary(loaded([user('Build'), answer('Working'), { role: 'error', content: 'dropped' }])).state).toBe(FINISHED_STATE.FAILED);
    for (const reason of ['spend_ceiling', 'round_cap', 'time_limit', 'content_filter']) {
      expect(finishedSummary(loaded([user('Build'), answer('Partial', { incompleteReason: reason })])).state).toBe(FINISHED_STATE.FAILED);
      expect(finishedSummary(loaded([user('Build'), answer('', { incompleteReason: reason })])).state).toBe(FINISHED_STATE.FAILED);
    }
    expect(finishedSummary(loaded([user('Build')])).state).toBe(FINISHED_STATE.FAILED);
    // A later message with no answer is a turn that did not finish, not the earlier result.
    expect(finishedSummary(loaded([user('a'), answer('done'), user('now more')])).state).toBe(FINISHED_STATE.FAILED);
  });
});

describe('sidebarFinishedMarks', () => {
  it('marks failed turns as failed, others as finished, and skips stopped ones', () => {
    const marks = sidebarFinishedMarks([
      task('ok', daysAgo(1), { messages: [user('hi'), answer('hello')] }),
      task('bad', daysAgo(1), { messages: [user('Build'), answer('Working'), { role: 'error', content: 'dropped' }] }),
      task('stop', daysAgo(1), { messages: [user('Build'), answer('Halfway', { incompleteReason: 'user_stopped' })] }),
      task('cold', daysAgo(1), { messagesStatus: 'idle' }),
    ]);
    expect([...marks]).toEqual([['ok', 'finished'], ['bad', 'failed'], ['cold', 'unseen']]);
  });

  it('is empty without tasks', () => {
    expect(sidebarFinishedMarks(undefined).size).toBe(0);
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

describe('forgetContinueCard', () => {
  it('drops the key the Continue card left, and nothing else', () => {
    window.localStorage.setItem('anton.home.continueDismissed', 't1');
    window.localStorage.setItem('cowork:home-task-seen:v1', '{}');
    forgetContinueCard();
    expect(window.localStorage.getItem('anton.home.continueDismissed')).toBeNull();
    expect(window.localStorage.getItem('cowork:home-task-seen:v1')).toBe('{}');
  });
});
