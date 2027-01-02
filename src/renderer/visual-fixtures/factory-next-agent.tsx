import './factory-next-agent-bridge';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { agent, draftPrAsk, ask as openAsk, queuedStart, snapshot } from '../cowork/factory/inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../cowork/factory/inbox/inboxSnapshot';
import { FactoryAskCards } from '../cowork/factory/asks/FactoryAskCards';
import type { AskAgentRow } from '../cowork/factory/asks/askHeading';
import { recordReplacedAsk } from '../cowork/factory/asks/replacedAsks';
import { writeReply } from '../cowork/factory/asks/replies';
import type { FactoryAsk } from '../cowork/factory/asks/types';
import { FactoryProjectSettingsProvider } from '../cowork/factory/projectSettings/FactoryProjectSettings';
import { WorkItemStartAsks } from '../cowork/factory/start/WorkItemStartAsks';
import { changeLocale, type AppLocale } from '../lib/i18n';
import { LOGIN_TEST_ID, SYNC_JOB_ID } from './factory-sample-ids';
import { shortWorkItemId } from '../../shared/factory-worktree';
import type { WorkItemMode } from '../../shared/factory-contract';
import { QUEUED_START_MARKER, type QueuedStart } from '../../shared/factory-queued-start';
import { AUTH, skillLayerRoute } from './skill-layers-scenario';
import type { WorkItemSuggestion } from '../../shared/factory-contract';

/* The next-agent card an agent's hand-off opens: Plan hands off to
   Build and suggests its picks, Opus 5.5 at Xhigh, as the D-NextMore board
   draws it, and Build hands off to Review, as
   R7-Asks draws it. Open with `npm run dev:renderer` at
   /factory-next-agent-fixture.html; ?case=review shows Build to Review,
   ?case=launch Plan to Build on the sync job, R13-Launch's build side,
   ?theme=dark the dark pass in the Normal style, and ?lng=de another language.
   ?case=card draws the hand-off as the Inbox's card, the way D-NextMore
   draws it, rather than as the work item page's row.
   ?case=rows gives the hand-off a Markdown summary, and ?case=five opens five
   permission asks on an agent, as the agent page lists them, so the rows
   scroll. ?layers puts the ask in the project auth on a Feature work item,
   in the ENG-5314 boards' scenario (skill-layers-scenario.ts), so the
   card's Before Build starts (Details, then that tab) lists Build's skill
   lines; with ?case=launch it draws D-NextMore-Line-eng5314's state, where
   the bridge reads the user's Claude Code settings and Build's worktree
   folder is known. The hand-off's card is on a Manual work item,
   so its permission line says Build starts in Claude Code's default mode;
   with &mode=auto the work item is Auto, and the line names auto mode.
   ?case=codex-tab and ?case=codex-engine draw the hand-off with
   Build on Codex · your sign-in and on Codex · MindsHub, whose
   permission line (Details, then Before Build starts) says how the Mode
   starts it: Manual, or Auto with &mode=auto. On the tab, &managed has an
   administrator's file turn Codex's asks off, and on the engine &readonly
   makes the Code Project Read only.
   ?case=draft-pr shows Build's draft PR ask, as the D-DraftPR board
   draws it, and ?case=draft-pr-review Review's, with a PR that merges first
   and the Depends-On line the sidecar adds under the body for it.
   ?case=auto draws the Inbox's cards in an Auto work item, as the
   Auto line board draws them: Build's own plan and its question, which
   Auto answers, then a permission, a sign-off and Review's draft PR, which
   need you, and last the plan in a Manual work item, with no tag.
   ?case=auto-rows draws the same asks as the work item page's rows, with
   the draft PR as its card above them.
   ?case=prepared-a, prepared-b and prepared-c draw the prepared work item's
   board of Plan's card on a new work item: a, no kind picked, with coord-auth's Small fix and Lean; b, Debug picked in the
   Start box, with its Sonnet 5.5; c, the Small fix row with no suggestion.
   ?case=prepared-own is a's work item with Codex · your sign-in picked in
   the Start box, which the card keeps under the suggested kind and depth.
   With &mode=manual or &mode=auto, a prepared card knows its work item's
   Mode, which its permission line names, and in Auto its foot shows
   "Needs you" beside Start.
   ?case=prepared-repos is a's card with ENG-5761's Repositories row: the
   work item takes cowork-server and cowork, which coord-auth picked from the
   ticket, of the Project's 17 repositories (PREPARED_REPOSITORIES). Its
   saves answer 200, and its reopen never comes. With &frame=board the card
   sits where the round-5761 boards draw it in their 1440 x 900 frame: in
   the right column of 546px, inside its 1px rule and 12px gutters, 18px
   under the page head's rule.
   ?case=sent-back draws Plan's new attempt after a Send back whose start a
   launch check held, as the work item page's row: "Plan's draft is sent
   back", with Start Plan again, and under it the note card and the red card
   of an extra folder that stopped the redo (D-NextMore-SentBack-eng5651).
   ?case=auto-held draws the hand-off on an Auto work item, a small fix whose
   harness used the user's own sign-in when it opened, so Auto waits to start
   Build and the row says why, with Harness settings (D-NextMore-HandOff-owed).
   ?case=queue draws Build's hand-off to Review while an agent still works in
   the folder, as the WI-Queue boards draw it, a list for each row: the Start
   that would queue, then one that waits, one that Build's cut turn stopped
   and one that Build's own task stopped.
   ?case=reply draws the rows of the agents that wait for a reply, as the
   WI-ReplyRow board does, in the 456px a 500px page leaves them: Build in
   Claude Code, Plan on Codex · MindsHub with the end of a long question,
   and Review, which went on before the text in its box was sent. Under them
   is the note over an ask that took another's place (R7-Ask-Replaced). */

const params = new URLSearchParams(window.location.search);
const layers = params.has('layers');
/* The ask's Project: auth with ?layers. */
const projectId = layers ? AUTH.id : 'p-1';
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.dataset.theme = theme;
document.body.dataset.skin = 'normal';
document.body.classList.add(theme === 'dark' ? 'gf-theme-dark' : 'gf-theme-light');
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

/* ENG-5761's Project: 17 repositories, the boards' seven and ten more that
   sort after them, so + Add's list opens on the boards' five. */
const REPOSITORY_NAMES = ['anton', 'cowork', 'cowork-server', 'factory-sample', 'factory-skills', 'mindsdb', 'mindshub_frontend',
  'northwind-api', 'ops-runbooks', 'pg-tools', 'sdk-js', 'sdk-python', 'status-page', 'web-docs', 'widgets', 'worker', 'zapier-app'];
const PREPARED_REPOSITORIES = REPOSITORY_NAMES.map(name => ({
  id: 'res-' + name, name, kind: 'repository', commands: [], source_url: `https://github.com/mindsdb/${name}.git`, provider: 'github',
  repository: 'mindsdb/' + name, connector_name: null, default_branch: 'main', checkout_strategy: 'worktree',
  /* Cloned on this Mac, so the launch checks let Start on. */
  local_path: '/Users/alex/Projects/mindsdb/' + name, computer_id: 'local',
}));
const workItemRepository = (name: string) => ({ resource_id: 'res-' + name, repo: 'mindsdb/' + name, base_branch: 'main',
  branch_created_at: null, tier_key: 'github.com/mindsdb/' + name });

/* The sidecar reads the card makes, answered as a free checkout would. */
const originalFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.includes('/coding/models')) return Response.json({ items: [] });
  if (url.includes('/coding/projects/')) {
    return Response.json(params.get('case') === 'prepared-repos' ? { folders: [], resources: PREPARED_REPOSITORIES } : { resources: [] });
  }
  /* The Repositories row's save of the work item's repositories. */
  if (params.get('case') === 'prepared-repos' && url.includes('/factory/work-items/') && init?.method === 'PATCH') {
    return Response.json({ id: LOGIN_TEST_ID });
  }
  /* No first start and no hand-off opening yet: the agent hasn't started. */
  if (url.includes('/first-start') || url.includes('/launch-opening')) return new Response(null, { status: 404 });
  /* The kinds' rows the prepared cards open on: Small fix on Sonnet 5.5 at
     Medium, Debug on Opus 5.5 at Xhigh, and the user's defaults. */
  if (url.includes('/kind-of-work/prefill')) {
    const query = new URL(url, window.location.href).searchParams;
    const kind = query.get('work_kind');
    /* Codex's own row, which a harness the user picked reads. */
    if (query.get('harness') === 'codex_tab') {
      return Response.json({ prefill: { harness: 'codex_tab', launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual' },
        prefill_source: 'harness_default' });
    }
    const [model, effort] = kind === 'debug' ? ['claude-opus-5-5', 'xhigh'] : ['claude-sonnet-5-5', kind ? 'medium' : 'high'];
    return Response.json({ prefill: { harness: 'claude_code', launch_mode: 'own_login', model, effort, ultracode: false, mode: 'manual' },
      prefill_source: kind ? 'kind_of_work_table' : 'user_default' });
  }
  /* The prepared cards' Start reads the sidecar's skill preview for Start
     work, which names its built-in skill alone, so nothing blocks Start. */
  if (params.get('case')?.startsWith('prepared-')) {
    if (url.includes('/factory/version')) {
      return Response.json({ factory_api_version: '0123456789ab', factory_api_markers: ['skill-dependencies'] });
    }
    if (url.includes('/factory/skill-dependencies')) {
      return Response.json({ roots: ['start-work'], warnings: [], refusal: null,
        skills: [{ name: 'start-work', layer: 'built_in', source_name: 'Built-in', version: '1', replaced: [], requires: [] }] });
    }
  }
  /* A sidecar that keeps a queued Start, so the first row's Start stays on. */
  if (params.get('case') === 'queue' && url.includes('/factory/version')) {
    return Response.json({ factory_api_version: '0123456789ab', factory_api_markers: [QUEUED_START_MARKER] });
  }
  const scenario = layers ? skillLayerRoute(new URL(url, window.location.href)) : undefined;
  if (scenario !== undefined) return Response.json(scenario);
  return originalFetch(input, init);
};

const OPUS = 'claude-opus-5-5';
const MODELS = [{ id: OPUS, name: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' }];
const MODEL_META = { modelEfforts: {
  [OPUS]: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  'claude-sonnet-5-5': { efforts: ['low', 'medium', 'high'] },
} };
/* The prepared cards' catalog, in which Sonnet 5.5 takes Xhigh, as the
   prepared work item's board draws it on case b. The card shows and sends
   only an effort its model takes, as every Start does. */
const PREPARED_META = { modelEfforts: { ...MODEL_META.modelEfforts, 'claude-sonnet-5-5': { efforts: ['low', 'medium', 'high', 'xhigh'] } } };

/* The Codex harness Build starts on, on ?case=codex-tab and ?case=codex-engine. */
const CODEX_CASES = { 'codex-tab': 'codex_tab', 'codex-engine': 'codex_engine' } as const;
const codexCase = params.get('case');
const codexHarness = codexCase === 'codex-tab' || codexCase === 'codex-engine' ? CODEX_CASES[codexCase] : null;
const queue = params.get('case') === 'queue';
const review = params.get('case') === 'review' || queue;
const launch = params.get('case') === 'launch';
const workItemId = review || launch ? SYNC_JOB_ID : LOGIN_TEST_ID;
/* Build's line opens with the words cowork-server's handoffs._start_line_head
   writes for a feature's Build on Claude Code, and Plan's note follows
   on its own line. */
const BUILD_LINE = `Build on work item ${shortWorkItemId(LOGIN_TEST_ID)} (feature). Read it with work_item_get for ${LOGIN_TEST_ID}, `
  + 'and load your Factory skills feature and kickoff-ticket (in Claude Code, cowork-factory:feature and '
  + 'cowork-factory:kickoff-ticket) and follow them.\nBuild the fix for the flaky login test from Plan’s notes.';
/* R13-Launch's line: the head alone, for the sync job, a feature with no ticket. */
const LAUNCH_LINE = `Build on work item ${shortWorkItemId(SYNC_JOB_ID)} (feature). Read it with work_item_get for ${SYNC_JOB_ID}.`;
const ask = openAsk('handoff', {
  kind: 'next_agent', opened_seq: 7, agent_name: review ? 'Build' : 'Plan', project_id: projectId,
  opened_at: new Date(Date.now() - 60_000).toISOString(),
  work_item_id: workItemId, session_id: review ? 'build-3f9a1c2e' : launch ? 'start-work-3f9a1c2e' : 'start-work-8b2d4e6f',
  /* The folder Build starts in, so the permission line reads its settings. */
  ...(layers && { agent_folder: { path: '/Users/alex/.cowork/worktrees/auth/feat-add-retry-sync-job', base_ref: 'main' } }),
  summary: review ? 'Ready for review' : 'Ready to build', questions: [],
  handoff: { kind: 'next', flow_agent: review ? 'build' : 'start_work', report_written: true },
  proposal: {
    flow_agent: review ? 'review' : 'build', ...(layers && { work_kind: 'feature' as const }), harness: 'claude_code', launch_mode: 'own_login', model: OPUS,
    effort: review ? 'high' : 'xhigh', ultracode: false, proposed_by_session_id: null, proposed_by_name: null,
    start_line: review ? 'Review the retry change on the sync job, then save your findings with library_write.'
      : launch ? LAUNCH_LINE : BUILD_LINE,
    ...(!review && !launch && { suggestion: { by: 'start_work' as const, pick: { harness: 'claude_code' as const, model: OPUS, effort: 'xhigh', ultracode: false } } }),
  },
});

/* The hand-off with Build on Codex, whose own model and effort it runs on.
   The Code Project's mode shows on no line unless it is Read only. */
const codexAsk: FactoryAsk = {
  ...ask, permission: params.has('readonly') ? { engine_mode: 'read_only', skips_asks: false } : { engine_mode: 'full_access', skips_asks: false },
  proposal: { ...ask.proposal!, harness: codexHarness ?? 'codex_tab', launch_mode: null, model: null, effort: null, suggestion: undefined },
};

/* Plan's new attempt, opened by the person's Send back on its draft at
   10:14 AM and held, so it waits on the person's Start (handoff.sent_back
   `waits`). Its start then failed on the project's extra folder
   ~/work/fixtures, which the sidecar kept on the reopened ask. */
const SENT_BACK_NOTE = 'Keep the session store as it is. Fix only the cookie parser, and add the regression test.';
const sentBackAt = new Date();
sentBackAt.setHours(10, 14, 0, 0);
const sentBackAsk: FactoryAsk = {
  ...ask, agent_name: 'Plan', summary: 'Ready to build',
  handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, redo_of: 'start-work-8b2d4e6f',
    sent_back: 'waits', sent_back_at: sentBackAt.toISOString() },
  /* The page has no home folder to shorten, so the folder reads as desktop main shows it. */
  launch_failure_reason: 'extra_folder_unavailable', launch_failure_folder: '~/work/fixtures',
  proposal: { ...ask.proposal!, flow_agent: 'start_work', effort: 'high', suggestion: undefined,
    start_line: `Start work on work item ${shortWorkItemId(LOGIN_TEST_ID)}.\n${SENT_BACK_NOTE}` },
};

/* Build's hand-off on the Auto small fix, held for its own sign-in. */
const heldAsk: FactoryAsk = { ...ask, auto_start_hold: 'kind_own_login', proposal: { ...ask.proposal!, work_kind: 'small_fix' } };

/* Build's hand-off to Review in each state of its queue. The bridge reads the
   folder of `queue-offer` as busy. */
const BUILD_SESSION = 'build-3f9a1c2e';
const queuedAsk = (id: string, fields: Partial<QueuedStart> | null): FactoryAsk => ({ ...ask, ask_id: id,
  queued_start: fields && queuedStart({ holder: { session_id: BUILD_SESSION, flow_agent: 'build', name: 'build-12' }, ...fields }) });
const QUEUE_ASKS: FactoryAsk[] = [
  queuedAsk('queue-offer', null),
  queuedAsk('queue-waits', {}),
  queuedAsk('queue-cut', { waits_on: 'cut', needs_you: true }),
  queuedAsk('queue-task', { waits_on: 'background', task: 'pnpm dev', needs_you: true }),
];
const QUEUE_SNAPSHOT = snapshot({ sessions: [agent(BUILD_SESSION, SYNC_JOB_ID, { name: 'build-12' })] });

/* The agents that wait for a reply, and an ask that took the place of one the user answered. */
const replyWait = (question: string, cut = false) => ({ question, cut, turn_index: 3, since: new Date(Date.now() - 34 * 60_000).toISOString() });
const REPLY_AGENTS = [
  agent(BUILD_SESSION, SYNC_JOB_ID, { name: 'build-12', flow_agent: 'build', group: 'idle', state: 'idle',
    reply_wait: replyWait('Do you want me to fix it here too? If not, I’ll leave it for its own work item.') }),
  agent('start-work-3f9a1c2e', SYNC_JOB_ID, { name: 'plan-12', flow_agent: 'start_work', harness: 'codex_engine', group: 'idle', state: 'idle',
    reply_wait: replyWait('…and the second option keeps one queue for every project, which is simpler to run. Which of the two should the plan take?', true) }),
  agent('review-3f9a1c2e', SYNC_JOB_ID, { name: 'review-12', flow_agent: 'review' }),
];
const REPLY_SNAPSHOT = snapshot({ sessions: REPLY_AGENTS });
const replacedAsk = (id: string, command: string, order: number) => openAsk(id, {
  kind: 'permission', opened_seq: order, agent_name: 'Build', project_id: 'p-1', work_item_id: SYNC_JOB_ID, session_id: BUILD_SESSION, summary: 'Bash',
  opened_at: new Date(Date.now() - 60_000).toISOString(),
  grant: { type: 'command', command, paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] },
});
if (params.get('case') === 'reply') {
  writeReply('review-3f9a1c2e', replyWait('Should the findings go in one page, or one page for each repository?'), 'One page, please.');
  recordReplacedAsk({ ask: replacedAsk('replaced', 'pnpm test', 30), closed: true });
}

const rowsCase = params.get('case');
/* Plan's first start, open with no go, as Create leaves it, and the work
   item's kind and coord-auth's suggestion for each prepared case. */
const preparedCase = rowsCase === 'prepared-a' || rowsCase === 'prepared-b' || rowsCase === 'prepared-c' || rowsCase === 'prepared-own'
  || rowsCase === 'prepared-repos' ? rowsCase : null;
const suggested = (fields: Partial<WorkItemSuggestion>): WorkItemSuggestion => ({
  work_kind: null, model: null, depth: null, reason: 'The login test is flaky since the session cache change.',
  coordinator_name: 'coord-auth', stored_at: new Date().toISOString(), ...fields,
});
const PREPARED = {
  'prepared-a': { work_kind: null, suggestion: suggested({ work_kind: 'small_fix', depth: 'lean' }) },
  'prepared-b': { work_kind: 'debug' as const, suggestion: suggested({ model: 'claude-sonnet-5-5' }) },
  'prepared-c': { work_kind: 'small_fix' as const, suggestion: null },
  'prepared-own': { work_kind: null, suggestion: suggested({ work_kind: 'small_fix', depth: 'lean' }) },
  'prepared-repos': { work_kind: null, repositories: ['cowork-server', 'cowork'].map(workItemRepository),
    suggestion: suggested({ work_kind: 'small_fix', depth: 'lean', repositories: ['res-cowork-server', 'res-cowork'], repositories_from: 'ticket' }) },
};
/* The harness the user picked in the Start box, on ?case=prepared-own. */
const ownHarness = rowsCase === 'prepared-own'
  ? { harness: 'codex_tab' as const, launch_mode: null, own_picks: { harness: true, model: false, effort: false } }
  : { harness: 'claude_code' as const, launch_mode: 'own_login' as const };
const preparedAsk = openAsk('start-work', {
  kind: 'next_agent', state: 'open', opened_seq: 3, agent_name: 'Plan', project_id: 'p-1', work_item_id: LOGIN_TEST_ID,
  opened_at: new Date(Date.now() - 60_000).toISOString(), summary: 'Plan', handoff: null, questions: [],
  proposal: { flow_agent: 'start_work', ...ownHarness, model: null, effort: null, ultracode: false,
    start_line: `Start work on work item ${shortWorkItemId(LOGIN_TEST_ID)}.`, proposed_by_session_id: null, proposed_by_name: null },
});
const HANDOFF = [
  'TLDR; Plan wrote the plan for `fee(amount)` in billing_core.py, and Build can start.',
  '',
  '## What Build does',
  '1. Add `fee(amount)` to **billing_core.py**.',
  '2. Cover zero, negative and rounding cases in `test_billing_core.py`.',
  '3. Run `pytest -q` and save the output.',
  '',
  '- Keep the public API as it is.',
  '- Write the report with library_write.',
].join('\n');
const permission = (id: string, command: string, minutes: number) => openAsk(id, {
  kind: 'permission', opened_seq: 8 + minutes, agent_name: 'Plan', project_id: 'p-1', work_item_id: LOGIN_TEST_ID,
  session_id: 'start-14', summary: 'Bash', opened_at: new Date(Date.now() - minutes * 60_000).toISOString(),
  grant: { type: 'command', command, paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] },
});
const five = ['npm test', 'pytest -q', 'git status', 'ls -la', 'make lint'].map((command, index) => permission(`perm-${index}`, command, index + 1));
/* The draft PR ask an agent's pr_create_draft call opens, with a deadline
   30 seconds inside the call's 10-minute tool timeout. */
const draftReview = rowsCase === 'draft-pr-review';
const draftPr = draftPrAsk('draft-pr', {
  opened_seq: 9, agent_name: draftReview ? 'Review' : 'Build', project_id: 'p-1', work_item_id: LOGIN_TEST_ID,
  session_id: draftReview ? 'review-8b2d4e6f' : 'build-8b2d4e6f', opened_at: new Date(Date.now() - 60_000).toISOString(),
  expires_at: new Date(Date.now() + 9 * 60_000).toISOString(), expiry_effect: 'no_answer',
}, draftReview ? {
  agent: 'review', merge_after: ['mindsdb/cowork-server#418'],
  published_body_tail: '\n\nDepends-On: https://github.com/mindsdb/cowork-server/pull/418',
} : {});

/* The Auto line board's cards on the sync job, oldest first, as the Inbox
   lists them. The sidecar gives Build's plan and its question an answer for
   Auto, and the rest none. */
const autoOpened = (order: number) => ({ opened_seq: 20 + order, opened_at: new Date(Date.now() - (10 - order) * 60_000).toISOString() });
const autoAsk = (id: string, order: number, fields: Parameters<typeof openAsk>[1]) => openAsk(id, {
  agent_name: 'Build', project_id: 'p-1', work_item_id: SYNC_JOB_ID, session_id: 'build-' + id, ...autoOpened(order), ...fields,
});
/* Build's own plan in its Claude Code tab, which says the build's effort. */
const autoPlan = autoAsk('plan', 1, {
  kind: 'plan_review', source: 'hook', harness: 'claude_code', handoff: null, summary: 'ExitPlanMode',
  plan: 'Retry the sync job three times with backoff.', auto: { decision: 'plan_accepted' },
});
const AUTO_CARDS: FactoryAsk[] = [
  autoPlan,
  autoAsk('question', 2, {
    kind: 'question', source: 'mcp', expiry_effect: 'no_answer', summary: 'Back off exponentially, or retry every 30 seconds?',
    questions: [{ text: 'Back off exponentially, or retry every 30 seconds?', multi_select: false, is_other: true, suggested: 'Exponential',
      options: [{ label: 'Exponential', description: 'Waits 1 s, 2 s, then 4 s' }, { label: 'Every 30 s', description: '30 s between tries' }] }],
    auto: { decision: 'answer', option: 'Exponential' },
  }),
  autoAsk('permission', 3, { kind: 'permission', summary: 'Bash', grant: { type: 'command', command: 'make deploy', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } }),
  autoAsk('sign-off', 4, {
    kind: 'sign_off', summary: 'Build opened PR #812. Sign it off, or send it back with a note.',
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true },
  }),
  /* Review's push and draft PR, which reach other people. */
  draftPrAsk('auto-draft-pr', {
    agent_name: 'Review', project_id: 'p-1', work_item_id: SYNC_JOB_ID, session_id: 'review-draft-pr', ...autoOpened(5),
    expires_at: new Date(Date.now() + 9 * 60_000).toISOString(), expiry_effect: 'no_answer',
  }, { agent: 'review' }),
];
const syncJobTitle = () => 'Add retry to the sync job';
/* Each card's agent: Build on its plan step at High, and Review. */
const autoRow = (sessionId: string): AskAgentRow => sessionId.startsWith('review-') ? { name: 'review-12', flow_agent: 'review' }
  : { name: 'build-12', flow_agent: 'build', pick: { model: OPUS, effort: 'high' }, step: 'plan' };

function AutoCards() {
  const cards = (asks: FactoryAsk[], mode: WorkItemMode) => <FactoryAskCards asks={asks} workItemTitle={syncJobTitle} workItemMode={() => mode}
    agentRow={autoRow} onAnswer={async () => {}} onOpenTerminal={() => {}} models={MODELS} modelMeta={MODEL_META} />;
  return <div style={{ width: 345, display: 'grid', gap: 16 }} data-shot="auto-cards">
    {cards(AUTO_CARDS, 'auto')}
    {cards([{ ...autoPlan, ask_id: 'manual-plan', session_id: 'build-manual', auto: undefined }], 'manual')}
  </div>;
}

function AutoRows() {
  return <div style={{ width: 680 }} data-shot="auto-rows">
    <WorkItemStartAsks asks={AUTO_CARDS} workItemId={SYNC_JOB_ID} workItemTitle={syncJobTitle()} workItemMode="auto" storeKey="fixture"
      projectId="p-1" agentRow={autoRow} answer={async () => {}} models={MODELS} modelMeta={MODEL_META} />
  </div>;
}

function QueueRows() {
  return <InboxSnapshotProvider value={QUEUE_SNAPSHOT}>
    <div style={{ width: 680, display: 'grid', gap: 16 }} data-shot="queue-rows">
      {QUEUE_ASKS.map(asked => <FactoryAskCards key={asked.ask_id} layout="rows" asks={[asked]} onAnswer={async () => {}} onOpenTerminal={() => {}}
        models={MODELS} modelMeta={MODEL_META} />)}
    </div>
  </InboxSnapshotProvider>;
}

function ReplyRows() {
  return <InboxSnapshotProvider value={REPLY_SNAPSHOT}>
    <div style={{ width: 456, display: 'grid', gap: 16 }} data-shot="reply-rows">
      <WorkItemStartAsks asks={[]} replyAgents={REPLY_AGENTS} workItemId={SYNC_JOB_ID} storeKey="fixture" projectId="p-1" answer={async () => {}}
        models={MODELS} modelMeta={MODEL_META} live />
      <FactoryAskCards asks={[replacedAsk('replacement', 'pnpm test --filter sync', 31)]} stood={() => true} onAnswer={async () => {}} onOpenTerminal={() => {}} />
    </div>
  </InboxSnapshotProvider>;
}

/* The card's top in the round-5761 boards' frame: the page head, its rule,
   and the right column's 18px. */
const BOARD_CARD_TOP = Number(params.get('top')) || 74;
/* The hand-off's work item's mode: Manual, or Auto with &mode=auto. */
const handoffMode: WorkItemMode = params.get('mode') === 'auto' ? 'auto' : 'manual';
/* The prepared card's, which it knows only with &mode. */
const preparedMode = params.has('mode') ? handoffMode : undefined;

function Fixture() {
  const [ready, setReady] = useState(false);
  useEffect(() => { changeLocale((params.get('lng') || 'en') as AppLocale).then(() => setReady(true)); }, []);
  if (!ready) return null;
  if (preparedCase) {
    const item = { id: LOGIN_TEST_ID, project_id: 'p-1', title: 'Fix the flaky login test', notes_page_id: null, item_type: 'work_item' as const,
      state: 'draft' as const, mode: preparedMode ?? ('manual' as const), repositories: [], ...PREPARED[preparedCase] };
    const card = <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]}
      modelMeta={{}} skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}><WorkItemStartAsks asks={[preparedAsk]} workItemId={LOGIN_TEST_ID} storeKey="fixture" projectId="p-1" answer={async () => {}}
      models={MODELS} modelMeta={PREPARED_META} workItem={item} workItemMode={preparedMode} live /></FactoryProjectSettingsProvider>;
    if (params.get('frame') === 'board') {
      return <div style={{ position: 'relative', width: 1440, height: 900, overflow: 'hidden' }} data-shot="board-frame">
        <div style={{ position: 'absolute', left: 895, top: BOARD_CARD_TOP, width: 545, padding: '0 12px', boxSizing: 'border-box' }}>{card}</div>
      </div>;
    }
    return <main style={{ width: 956, maxWidth: 'calc(100% - 48px)', padding: '24px' }} data-shot="prepared-card">{card}</main>;
  }
  return <main style={{ maxWidth: 1040, margin: '0 auto', padding: '24px' }}>
    {rowsCase === 'auto' ? <AutoCards /> :
    rowsCase === 'auto-rows' ? <AutoRows /> :
    queue ? <QueueRows /> :
    rowsCase === 'reply' ? <ReplyRows /> :
    rowsCase === 'five' ? <FactoryAskCards layout="rows" inAgentView asks={five} onAnswer={async () => {}} onOpenTerminal={() => {}} /> :
    rowsCase === 'card' ? <FactoryAskCards asks={[ask]} onAnswer={async () => {}} onOpenTerminal={() => {}} models={MODELS} modelMeta={MODEL_META} /> :
    codexHarness ? <WorkItemStartAsks asks={[codexAsk]} workItemId={workItemId} storeKey="fixture" projectId={projectId}
      answer={async () => {}} models={MODELS} modelMeta={MODEL_META} workItemMode={handoffMode} /> :
    rowsCase === 'draft-pr' || draftReview ? <WorkItemStartAsks asks={[draftPr]} workItemId={LOGIN_TEST_ID} storeKey="fixture" projectId="p-1"
      answer={async () => {}} models={MODELS} modelMeta={MODEL_META} /> :
    <WorkItemStartAsks asks={[rowsCase === 'rows' ? { ...ask, summary: HANDOFF } : rowsCase === 'sent-back' ? sentBackAsk : rowsCase === 'auto-held' ? heldAsk : ask]}
      workItemId={workItemId} storeKey="fixture" projectId={projectId}
      answer={async () => {}} models={MODELS} modelMeta={MODEL_META} workItemMode={rowsCase === 'auto-held' ? 'auto' : handoffMode} />}
  </main>;
}

createRoot(document.getElementById('root')!).render(<StrictMode>
  <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={MODELS} modelMeta={MODEL_META}
    skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}} onOpenProjectKinds={() => {}}>
    <Fixture />
  </FactoryProjectSettingsProvider>
</StrictMode>);
