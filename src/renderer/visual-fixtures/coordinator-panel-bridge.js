/* Stand-ins for the desktop bridge's factoryLaunch member and for the
   sidecar's routes, set before platform/host and the API read them, so the
   coordinator's panel renders each of its states with no sidecar. The
   project id picks the coordinator read's answer: p-none has no
   coordinator, p-loading never answers, p-failed fails, and any other has a
   running coordinator, one agent started from its
   proposals and one reply. ?case=asks opens the coordinator's
   own ask. */

import { SYNC_JOB_ID } from './factory-sample-ids';

const params = new URLSearchParams(window.location.search);
const fixtureCase = params.get('case') ?? 'running';

const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
const SESSION = { session_id: 'coord-1', name: 'coord-general', state: 'working', launched_at: minutesAgo(40) };
const REPLY = {
  id: 'm1', sender: 'coord-general', subject: '', sent_at: minutesAgo(3),
  body: 'Add retry to the sync job is in Review. The review agent found two things to fix and is pushing them now. After your sign-off, it asks for reviews.',
};
const STARTED = {
  ask_id: 'ask-review-12', flow_agent: 'review', work_item_id: SYNC_JOB_ID, work_item_title: 'Add retry to the sync job',
  started_at: minutesAgo(8),
};
const lifecycle = ['replace', 'restart', 'review', 'writing'].includes(fixtureCase) ? {
  session_id: SESSION.session_id, ask_id: 'coordinator-card', kind: fixtureCase === 'restart' ? 'coordinator_restart' : 'coordinator_replace',
  stage: ['review', 'writing'].includes(fixtureCase) ? fixtureCase : 'offer',
  stopped_at: ['review', 'restart'].includes(fixtureCase) ? minutesAgo(3) : null,
  note: ['review', 'restart'].includes(fixtureCase) ? {
    page_id: 'pg_0123456789abcdef0123456789abcdef', version: 1,
    markdown: 'The sync retry is in review. Check the two remaining findings before merging.',
    written_at: minutesAgo(3), writer_kind: 'session', writer_name: SESSION.name, changed_since_stop: false,
  } : null,
} : null;
const coordinator = projectId => projectId === 'p-none'
  ? { project_id: projectId, name: 'coord-general', coordinator: null, replies: [], started: [] }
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
const incumbent = { ...SESSION, project_id: 'p1', flow_agent: 'coordinator', work_item_id: null, harness: 'claude_code',
  state: lifecycle?.stopped_at ? 'stopped' : SESSION.state, group: lifecycle?.stopped_at ? 'stopped' : 'working',
  state_since: lifecycle?.stopped_at ?? SESSION.launched_at };
const SNAPSHOT = {
  epoch: 1, as_of_seq: 40, sessions: [incumbent], work_items: [], open_asks: fixtureCase === 'asks' ? [QUESTION] : [],
};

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
  if (url.includes('/coding/projects/p')) return json({ id: 'p1', name: 'general', resources: [{ kind: 'repository', local_path: '/work/general' }] });
  if (url.includes('/skills')) return json({ skills: [] });
  return realFetch(input, init);
};

/* The factory's stream opens and stays quiet. */
window.EventSource = class {
  constructor() {
    this.onopen = null;
    this.onerror = null;
    setTimeout(() => this.onopen?.(), 0);
  }
  addEventListener() {}
  close() {}
};

window.antontron = {
  factoryLaunch: {
    supportsHostedClaude: () => true,
    heldSetup: async () => null,
    readMemory: async () => ({ level: 'normal', swap: '' }),
    preflight: async () => [],
    projectChecks: async () => [],
    previewStoppedAgent: async id => id === incumbent.session_id && lifecycle?.note ? {
      revision: 'fixture-review', coordinator: null, agent: { ...incumbent, note: lifecycle.note },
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
