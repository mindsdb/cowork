/* Stand-ins for the desktop bridge's factoryLaunch member and for the
   sidecar's routes, set before platform/host and the API read them, so the
   coordinator's panel renders each of its states with no sidecar. The
   project id picks the coordinator read's answer: p-none has no
   coordinator, p-loading never answers, p-failed fails, and any other has a
   running coordinator, one agent started from its
   proposals, one reply and what its session holds: two prompts, a tool step
   and its answers. ?case=asks opens the coordinator's
   own ask. The change cases draw the coordinator's change card as the
   C-Change boards do: ?case=change open, ?case=change-ended open after its
   coordinator ended, ?case=change-applied answered with a combine refused,
   ?case=change-kind answered with a kind change refused, and
   ?case=change-undone answered and then undone. ?case=restart-long is a
   stopped coordinator with a long transcript and a question the user
   answered before it stopped, under which its Restart card waits.
   With a stopped case, ?note=markdown gives the note D-Resume's three parts
   in Markdown, with bold, code and a list, and ?note=long a note long
   enough that the Resume popover folds it behind Details.
   The start card names the mode its coordinator starts in: Manual's, or
   Auto's with ?mode=auto. */

import { agent, ask, workItem } from '../cowork/factory/inbox/inboxFixtures';
import { LOGIN_TEST_ID, SYNC_JOB_ID } from './factory-sample-ids';

const params = new URLSearchParams(window.location.search);
const fixtureCase = params.get('case') ?? 'running';

const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
const SESSION = { session_id: 'coord-1', name: 'coord-general', state: 'working', launched_at: minutesAgo(40), launch_seq: 1, harness: 'claude_code' };
const REPLY = {
  id: 'm1', sender: 'coord-general', subject: '', sent_at: minutesAgo(3),
  body: 'Add retry to the sync job is in Review. The review agent found two things to fix and is pushing them now. After your sign-off, it asks for reviews.',
};
const STARTED = {
  ask_id: 'ask-review-12', flow_agent: 'review', work_item_id: SYNC_JOB_ID, work_item_title: 'Add retry to the sync job',
  started_at: minutesAgo(8),
};
const MARKDOWN_NOTE = '## Where it is\nWatching **4 agents** in general. Build\u2019s question about the retry cap is with you.\n\n'
  + '## Next\n- Pass your answer to Build.\n- Check Review\u2019s fixes in `sync/retry.ts`.\n\n## Open\nOne question for you about the retry cap.\n';
const NOTES = {
  markdown: MARKDOWN_NOTE,
  long: MARKDOWN_NOTE.replace('## Open\n', '## Open\n' + Array.from({ length: 14 }, (_, index) =>
    `- Finding ${index + 1}: the retry in \`sync/job${index + 1}.ts\` waits **${index + 2} s** before its next try.\n`).join('') + '\n'),
};
const longCase = fixtureCase === 'restart-long';
const restartCase = fixtureCase === 'restart' || longCase;
const lifecycle = ['replace', 'restart', 'restart-long', 'starting', 'writing'].includes(fixtureCase) ? {
  session_id: SESSION.session_id, ask_id: 'coordinator-card', kind: restartCase ? 'coordinator_restart' : 'coordinator_replace',
  stage: ['starting', 'writing'].includes(fixtureCase) ? fixtureCase : 'offer',
  stopped_at: fixtureCase === 'starting' || restartCase ? minutesAgo(3) : null,
  note: fixtureCase === 'starting' || restartCase ? {
    page_id: 'pg_0123456789abcdef0123456789abcdef', version: 1,
    markdown: NOTES[params.get('note')] ?? 'The sync retry is in review. Check the two remaining findings before merging.',
    written_at: minutesAgo(3), writer_kind: 'session', writer_name: SESSION.name, changed_since_stop: false,
  } : null,
} : null;
const changeCase = fixtureCase.startsWith('change');
const ended = fixtureCase === 'change-ended';
const coordinator = projectId => projectId === 'p-none'
  ? { project_id: projectId, name: 'coord-general', coordinator: null, replies: [], started: [] }
  : ended ? { project_id: projectId, name: 'coord-general', coordinator: null, replies: [REPLY], started: [STARTED] }
  : { project_id: projectId, name: 'coord-general', coordinator: lifecycle?.stopped_at ? { ...SESSION, state: 'stopped' } : SESSION, lifecycle, replies: [REPLY], started: [STARTED] };
const QUESTION = {
  ask_id: 'ask-c1', kind: 'question', session_id: 'coord-1', agent_name: 'coord-general', project_id: 'p1', work_item_id: null,
  summary: 'Which work item goes first?', grant: null, secret: false, state: 'open', opened_at: minutesAgo(2),
  questions: [{ text: 'Which work item goes first?', multi_select: false, is_other: true, options: [
    { label: 'Fix the flaky login test', description: null }, { label: 'Add retry to the sync job', description: null },
  ] }],
  expires_at: null, sent_at: null, refused_at: null, answerable_in: ['inbox', 'tab'], decision: null,
  repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false,
};
/* The open Replace ask whose card ?case=replace and ?case=starting draw: a
   second start found this coordinator running. At starting the user's Replace
   is sent and the note is written, and desktop main starts its successor. */
const REPLACE_ASK = ['replace', 'starting'].includes(fixtureCase) ? {
  ...QUESTION, ask_id: 'coordinator-card', kind: 'coordinator_replace', summary: 'Replace the coordinator?', questions: [],
  answerable_in: ['inbox'], opened_at: minutesAgo(6), sent_at: fixtureCase === 'starting' ? minutesAgo(4) : null,
  decision: fixtureCase === 'starting' ? 'replace' : null,
  proposal: { flow_agent: 'coordinator', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
    start_line: '', replaces: SESSION.session_id, replace_reason: 'second_start', proposed_by_session_id: null, proposed_by_name: null },
} : null;
/* A coordinator's ask as its rules have it write one: every open item in
   full, its choices and the recommendation, as Markdown. */
const LONG_QUESTION_TEXT = [
  'Add **First-time contributor setup** to the Context page?', '',
  '### First-time contributor setup', '',
  '- **Outcome:** A first-time contributor can run the app and its tests from `make dev` alone.',
  '- **Owner:** You, with Build on the parts in `cowork-server`.',
  '- **Read first:** [the setup guide](https://example.com/setup) and the notes at [the desk](http://127.0.0.1:8765/).', '',
  '### What changes', '',
  '1. The page gets one more initiative, under **Now**.',
  '2. New work items can name it, so their agents read it.',
  '3. Nothing moves on the initiatives already there.', '',
  '```sh', 'make dev && npx vitest run --maxWorkers=2 src/renderer/cowork/factory/asks/FactoryAskCards.test.tsx', '```', '',
  '### What I recommend', '',
  'Add it now. Two open work items already wait on the same setup steps, and <b>raw</b> marks stay as typed.',
].join('\n');
const LONG_QUESTION = { ...QUESTION, summary: LONG_QUESTION_TEXT, source: 'mcp', harness: 'claude_code', expiry_effect: 'no_answer',
  questions: [{ text: LONG_QUESTION_TEXT, multi_select: false, is_other: true, suggested: 'Add it now', options: [
    { label: 'Add it now', description: null }, { label: 'Change it first', description: null }, { label: 'Not now', description: null },
  ] }] };
const EXPIRED_QUESTION = { ...LONG_QUESTION, state: 'expired', opened_seq: 39, opened_at: minutesAgo(12), expires_at: minutesAgo(2), closed_at: minutesAgo(2) };
const incumbent = { ...SESSION, project_id: 'p1', flow_agent: 'coordinator', work_item_id: null, harness: 'claude_code',
  pick: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false },
  state: ended ? 'done' : lifecycle?.stopped_at ? 'stopped' : SESSION.state,
  group: ended ? 'ended' : lifecycle?.stopped_at ? 'stopped' : 'working',
  state_since: lifecycle?.stopped_at ?? SESSION.launched_at };

/* The C-Change boards' work items: the flaky login test and the CI jobs in
   progress at medium priority, each with a working Build, and the urgent
   sync job needing you. */
const CI_JOBS_ID = '5c7e9a1b-3d5f-4a7b-9c1d-2e4f6a8b0c2d';
const WORK_ITEMS = [
  workItem(18, { id: LOGIN_TEST_ID, title: 'Fix the flaky login test', priority: 3, session_ids: ['build-18'] }),
  workItem(19, { id: CI_JOBS_ID, title: 'Retry flaky CI jobs', priority: 3, session_ids: ['build-19'] }),
  workItem(12, { id: SYNC_JOB_ID, title: 'Add retry to the sync job', priority: 1, session_ids: ['build-12'] }),
];
const BUILDS = WORK_ITEMS.map(item => agent(item.session_ids[0], item.id,
  item.id === SYNC_JOB_ID ? { group: 'needs_you', state: 'needs_you' } : {}));
const row = { target_id: null, target_title: null, before: null, outcome: null, refusal: null, undo: false, selected: true };
const RAISE = { ...row, action: 'set_priority', work_item_id: LOGIN_TEST_ID, title: 'Fix the flaky login test', value: 2,
  reason: 'It blocks the release.' };
const COMBINE = { ...row, action: 'combine', selected: false, work_item_id: CI_JOBS_ID, title: 'Retry flaky CI jobs', value: null,
  target_id: LOGIN_TEST_ID, target_title: 'Fix the flaky login test', reason: 'Both fail on the same timeout.' };
const KIND = { ...row, action: 'set_kind', work_item_id: SYNC_JOB_ID, title: 'Add retry to the sync job', value: 'debug',
  reason: 'It is a bug hunt now.' };
const RAISED = { ...RAISE, outcome: 'applied', before: 3, undo: true };
const card = fields => ask('change-1', { kind: 'work_item_change', session_id: SESSION.session_id, agent_name: SESSION.name,
  source: 'sidecar', summary: 'Plan', answerable_in: ['inbox'], opened_at: minutesAgo(1), ...fields });
const OPEN_CHANGE = card({ changes: [RAISE, COMBINE] });
const answeredCard = second => card({ state: 'answered', answered_at: new Date().toISOString(), changes: [RAISED, second],
  undo_available: [0] });
const ANSWERED_CHANGE = fixtureCase === 'change-kind'
  ? answeredCard({ ...KIND, outcome: 'refused', refusal: 'work_kind_fixed' })
  : answeredCard({ ...COMBINE, outcome: 'refused', refusal: 'combine_unavailable' });
const answered = ['change-applied', 'change-kind', 'change-undone'].includes(fixtureCase);

export const SNAPSHOT = {
  epoch: 1, as_of_seq: 40, sessions: changeCase ? [incumbent, ...BUILDS] : [incumbent],
  work_items: changeCase ? WORK_ITEMS.map(item => answered && item.id === LOGIN_TEST_ID ? { ...item, priority: 2 } : item) : [],
  open_asks: fixtureCase === 'asks' ? [QUESTION] : longCase ? [{ ...QUESTION, opened_at: minutesAgo(5) }] : fixtureCase === 'asks-long' ? [LONG_QUESTION]
    : changeCase && !answered ? [OPEN_CHANGE] : REPLACE_ASK ? [REPLACE_ASK] : [],
  recent_change_cards: answered ? [ANSWERED_CHANGE] : [],
  recent_expired_asks: fixtureCase === 'asks-expired' ? [EXPIRED_QUESTION] : [],
};

/* The coordinator's stored session events, oldest first. */
const event = (seq, minutes, kind, data) => ({
  seq, at: minutesAgo(minutes), session_id: SESSION.session_id, harness: 'claude_code', source: 'hook', prompt_id: null, partial_fields: [], kind, data,
});
const turn = (index, prompt) => ({ turn_index: index, opened_by: 'user', prompt, spans: [], command: null });
const turnEnd = (index, reply) => ({ turn_index: index, reason: 'stop', reply, historical: false, phantom: false, restored: false });
/* The long transcript's earlier turns: an hour of questions and answers before the ones every case shows. */
const EARLIER = longCase ? Array.from({ length: 10 }, (_, at) => [
  event(1 + at * 3, 60 - at * 4, 'turn.started', turn(at + 1, `Where is work item ${at + 1} now?`)),
  event(2 + at * 3, 60 - at * 4, 'tool.used', { tool_name: 'Bash', tool_use_id: `t${2 + at * 3}`, turn_index: at + 1, success: true,
    input: { command: 'gh pr list --state open' }, output: `#${120 + at} Retry the sync job on a timeout`, from_agent: false, measurement_source: null }),
  event(3 + at * 3, 59 - at * 4, 'turn.ended', turnEnd(at + 1, `Work item ${at + 1} is in Review. Its agent found one thing to fix and pushed it. `
    + 'The review agent reads the change again now, and after your sign-off it asks for reviews from the two owners of the sync code.')),
]).flat() : [];
const EVENTS = [
  ...EARLIER,
  event(31, 14, 'turn.started', turn(1, 'What’s left on the sync job retry?')),
  event(32, 14, 'tool.used', { tool_name: 'Bash', tool_use_id: 't32', turn_index: 1, success: true, input: { command: 'git log --oneline -3' },
    output: '4f2a91c Retry the sync job on a timeout\n9b17e03 Add the retry budget\n1c0d5aa Read the job state once', from_agent: false,
    measurement_source: null }),
  event(33, 13, 'turn.ended', turnEnd(1, 'Add retry to the sync job is in Build. Its plan needs your approval.')),
  event(34, 6, 'turn.started', turn(2, 'The flaky login test should go first. And it looks like the same work as Retry flaky CI jobs.')),
  event(35, 5, 'turn.ended', turnEnd(2, 'Here’s what I’d change:')),
];

const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  if (url.includes('/factory/coordinator')) {
    const projectId = new URL(url, window.location.href).searchParams.get('project_id');
    if (projectId === 'p-loading') return new Promise(() => {});
    if (projectId === 'p-failed') return new Response('{}', { status: 500 });
    return json(coordinator(projectId));
  }
  if (url.includes('/factory/state')) return json(SNAPSHOT);
  if (url.includes('/factory/sessions/') && url.includes('/events')) {
    const after = Number(new URL(url, window.location.href).searchParams.get('after'));
    return json({ items: EVENTS.filter(row => row.seq > after), as_of_seq: SNAPSHOT.as_of_seq, epoch: SNAPSHOT.epoch, more: false });
  }
  /* Undo's PATCH, which sets the work item's priority back. */
  if (url.includes('/factory/work-items/') && init?.method === 'PATCH') {
    const item = WORK_ITEMS.find(row => url.includes(row.id));
    return json({ ...item, ...JSON.parse(String(init.body)) });
  }
  if (url.includes('/coding/projects/p')) return json({ id: 'p1', name: 'general', resources: [{ kind: 'repository', local_path: '/work/general' }] });
  if (url.includes('/factory/kind-of-work/prefill')) {
    return json({ prefill_source: 'harness_default', prefill: { harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null,
      ultracode: false, mode: params.get('mode') === 'auto' ? 'auto' : 'manual' } });
  }
  if (url.includes('/skills')) return json({ skills: [] });
  /* The coordinator has no text sends waiting. */
  if (url.includes('/factory/send-records')) return json({ records: [] });
  return realFetch(input, init);
};

/* The user's answer to the coordinator's question, as the stream reports it. */
const ANSWERED = { kind: 'ask.answered', seq: 41, at: minutesAgo(4), project_id: 'p1', work_item_id: null, session_id: SESSION.session_id,
  source: 'sidecar', data: { ask_id: QUESTION.ask_id, decision: 'Fix the flaky login test', answered_in: 'inbox' } };

/* The factory's stream opens and stays quiet, but for ?case=restart-long's
   answer, which comes once the first read listed the question. */
window.EventSource = class {
  constructor() {
    this.onopen = null;
    this.onerror = null;
    this.listeners = new Map();
    setTimeout(() => this.onopen?.(), 0);
    if (longCase) setTimeout(() => this.listeners.get('factory-event')?.({ data: JSON.stringify(ANSWERED) }), 300);
  }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  close() {}
};

window.antontron = {
  factoryLaunch: {
    supportsHostedClaude: () => true,
    startsReplacements: () => true,
    coordinatorLifecycle: async () => true,
    heldSetup: async () => null,
    readMemory: async () => ({ level: 'normal', swap: '' }),
    preflight: async () => [],
    projectChecks: async () => [],
    readPermission: async ({ harness }) => harness === 'claude_code'
      ? { harness, unreadable: null, autoModeDisabled: false, configDirFromEnv: false } : null,
    previewStoppedAgent: async id => id === incumbent.session_id && lifecycle?.note ? {
      revision: 'fixture-review', coordinator: null, agent: { ...incumbent, stopped_at: lifecycle.stopped_at, note: lifecycle.note },
    } : null,
    launch: async () => ({ ok: true, agent: { sessionId: 'coord-1', workItemId: null } }),
    agents: async () => [],
    page: async () => null,
    async setVisible() {},
    write() {},
    resize() {},
    onData: () => () => {},
    onExit: () => () => {},
    onOpened: () => () => {},
  },
};
