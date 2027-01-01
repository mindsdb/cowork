/* Snapshot fixtures for the Inbox's tests, in the shape cowork-server's
   `GET /api/v1/factory/state` answers. */
import type { DraftPr } from '../../../../shared/factory-contract';
import type { QueuedStart } from '../../../../shared/factory-queued-start';
import type { FactoryAsk, KeptAsk } from '../asks/types';
import type { WorkItem } from '../workItems';
import type { InboxAgent, InboxSnapshot, InboxWorkItem } from './inboxModel';

export const NOW = Date.parse('2026-12-04T12:00:00Z');

export function minutesAgo(minutes: number): string {
  return new Date(NOW - minutes * 60_000).toISOString();
}

/* Work item `n`'s ID, for `n` below 100000000: a lowercase UUID4 that spells
   `n` in decimal digits in its first and last groups, so it reads back in a
   failure and its short ID differs from every other fixture's. 13 is
   00000013-0000-4000-8000-000000000013. IDs sort in the order of `n`. */
export function workItemUuid(n: number): string {
  return `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

/* Work item `n`, created `n` milliseconds after 10 hours before NOW, so a
   higher `n` is newer and every fixture's created time shows the same
   minute. It is in progress at Build, so its kind is fixed, as the sidecar
   stores it. Plan's pick, which can still change, takes
   `flow_step: 'start_work'` and `work_kind_fixed: false`. */
export function workItem(n: number, fields: Partial<InboxWorkItem> = {}): InboxWorkItem {
  return {
    id: workItemUuid(n), item_type: 'work_item', title: 'Work item ' + n, state: 'in_progress',
    flow_step: 'build', agent_step: 'plan', project_id: 'p1', sources: [], origin: null, repositories: [],
    work_kind: 'small_fix', work_kind_fixed: true, owner_user_id: 'owner', session_ids: [], parts_requested: null, parts: [],
    branch: null, prs: [], priority: 0, due: null, notes_page_id: null, mode: 'manual', prompts: [],
    combined_into: null, combined_from: [], snoozed_until: null, created_at: new Date(NOW - 600 * 60_000 + n).toISOString(),
    updated_at: minutesAgo(300), closed_reason: null, changed_seq: n, takes_linear_ticket: false, start_sign_off: null, handoff_under_way: false, done_stage_session: null, ...fields,
  };
}

/* Work item `n` as a work item request answers it (WorkItem): a request's
   answer always carries the repositories, which a lean read leaves out. */
export function answeredWorkItem(n: number, fields: Partial<WorkItem> = {}): WorkItem {
  return { ...workItem(n), repositories: [], ...fields };
}

export function agent(sessionId: string, workItemId: string | null, fields: Partial<InboxAgent> = {}): InboxAgent {
  return {
    session_id: sessionId, project_id: 'p1', work_item_id: workItemId, name: 'Build', harness: 'claude_code', flow_agent: 'build',
    pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' }, conversation_count: 1, background_tasks: 0, recurring_crons: 0,
    permission_mode: null, state: 'working', state_since: minutesAgo(31), last_signal_at: minutesAgo(1),
    launched_at: null, launch_seq: null, trust_step: false, owes_start_line: false, runs_on: null, picks_restart_due: false, plan_restart: null, watch_level: 'full', watch_cause: null, tools_cause: null, stop_pending: null, line_code: 'working',
    line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: null, trust_folder: null, more_folders: 0, answerable_any: false },
    unread_mail: 0, held_mail: fields.unread_mail ?? 0, mail_badge: null,
    mail_batch_id: fields.mail_badge === 'loop_stopped' || fields.mail_badge === 'permission_class' ? 'a'.repeat(64) : null,
    woken_by: null, woken_by_fallback: null, woken_by_others: 0,
    action_code: null, group: 'working', watch_codes: [], watch_action_code: null, codex_telemetry_missing: false,
    records_deleted: false, latest_page: null, part_label: null, pending_wakeups: 0, text_on_its_way: false,
    ...fields,
  };
}

export function ask(askId: string, fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return {
    ask_id: askId, kind: 'permission', session_id: null, agent_name: 'Build', project_id: 'p1', work_item_id: null,
    summary: 'Run npm test?', questions: [], grant: null, secret: false, state: 'open', opened_at: minutesAgo(2),
    expires_at: null, sent_at: null, refused_at: null, answerable_in: ['inbox', 'tab'], decision: null,
    repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false, ...fields,
  };
}

/* A Start of the next agent that waits for Build's turn to end, as its open
   ask's row carries it. */
export function queuedStart(fields: Partial<QueuedStart> = {}): QueuedStart {
  return {
    queued_at: '2026-12-14T09:00:00.000000Z', click: { pick: { model: null, effort: null, ultracode: false }, start_line: null, warnings: [] }, waits_on: 'turn', holder: { session_id: 'build', flow_agent: 'build', name: 'build-12' },
    task: null, hold: null, needs_you: false, ...fields,
  };
}

/* Build's push and draft PR, as pr_create_draft's ask carries them. */
export const DRAFT_PR: DraftPr = {
  repo: 'mindsdb/cowork', head: 'jdoe/ENG-123-login-flake', base: 'staging', title: 'Fix the flaky login test',
  body: 'The login test waited a fixed 500 ms for the session cookie, which CI sometimes took longer to set.\n\n'
    + 'It now waits for the cookie itself, for up to 5 seconds, and fails with the cookie jar in its message when the cookie never arrives.\n\n'
    + 'The test passed 50 runs in a row on CI.',
  merge_after: [], agent: 'build',
};

/* A kept card's copy of a question that a restart cut off, which the user
   can still answer, as the sidecar's keep helper fills it. */
export const KEPT_QUESTION: KeptAsk = {
  kept_from: 'ask-question', original_kind: 'question', original_opened_at: '2026-12-16T19:04:00Z', cut: 'restart',
  shown: { shows: 'questions', questions: [{
    text: 'Which database should the export read?', multi_select: false, is_other: true,
    options: [{ label: 'Postgres', description: null }, { label: 'SQLite', description: 'The local cache' }],
  }] },
  actions: ['answer', 'ask_again', 'dismiss'], answer_max_chars: 40, answer_may_have_reached: false,
};

/* A kept card (`kept_ask`), as the snapshot carries one: the original's
   summary, agent and work item, and its `kept`. */
export function keptAsk(askId: string, kept: Partial<KeptAsk> = {}, fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask(askId, {
    kind: 'kept_ask', session_id: 'b1', summary: 'Which database should the export read?', answerable_in: ['inbox'],
    kept: { ...KEPT_QUESTION, ...kept }, ...fields,
  });
}

/* The grant on every draft PR ask, the tool's own and the Claude Code
   hook's, which the paired test in src/shared/factory-contract.test.ts reads
   from the sidecar's own ask. */
export const DRAFT_PR_GRANT: NonNullable<FactoryAsk['grant']> = {
  type: 'mcp_tool', tool_name: 'mcp__cowork__pr_create_draft', command: null, paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [],
};

/* A draft PR ask, as the sidecar opens one: a reaches_people ask that the
   agent's pr_create_draft call opened. The sidecar's ask also carries
   DRAFT_PR_GRANT and a deadline 30 seconds inside the harness's tool timeout
   (570 seconds on Claude Code), which this one leaves off. A test that reads
   the grant passes `grant: DRAFT_PR_GRANT`, and one that reads the deadline
   sets expires_at and expiry_effect against its own clock. */
export function draftPrAsk(askId: string, fields: Partial<FactoryAsk> = {}, draft: Partial<DraftPr> = {}): FactoryAsk {
  const draftPr = { ...DRAFT_PR, ...draft };
  return ask(askId, {
    kind: 'reaches_people', source: 'mcp',
    summary: `Push ${draftPr.head} and open a draft PR on ${draftPr.repo} into ${draftPr.base}?`, draft_pr: draftPr, ...fields,
  });
}

export function snapshot(parts: Partial<InboxSnapshot> = {}): InboxSnapshot {
  return { epoch: 1, as_of_seq: 40, open_asks: [], sessions: [], work_items: [], unread: [], session_costs: [], today: null, left_out: [], ...parts };
}

/* Two work items that wait on the user, read at NOW: work item 13's agent
   has sat at the trust prompt in its terminal for 5 minutes, which opens no
   ask, and work item 14's agent asked 2 minutes ago to run a command. */
export function trustAndPermission(): InboxSnapshot {
  return snapshot({
    work_items: [workItem(13, { session_ids: ['trust-13'] }), workItem(14, { session_ids: ['build-14'] })],
    sessions: [
      agent('trust-13', workItemUuid(13), { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(5) }),
      agent('build-14', workItemUuid(14), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(2) }),
    ],
    open_asks: [ask('ask-14', {
      session_id: 'build-14', opened_at: minutesAgo(2), summary: 'Bash',
      grant: { type: 'command', command: 'git push --dry-run', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] },
    })],
  });
}

/* Criterion 1's four work items: one with an open ask, one in progress with
   no ask, one whose only agent is Stopped, and one to-do. */
export function fourGroups(): InboxSnapshot {
  return snapshot({
    work_items: [
      workItem(1, { title: 'A asks', session_ids: ['a1'] }),
      workItem(2, { title: 'B runs', session_ids: ['b1'] }),
      workItem(3, { title: 'C stopped', session_ids: ['c1'] }),
      /* A draft as the sidecar creates it: on Plan, with no step yet. */
      workItem(4, { title: 'D to-do', state: 'draft', flow_step: 'start_work', agent_step: null, work_kind: null }),
    ],
    sessions: [
      agent('a1', workItemUuid(1), { state: 'needs_you', group: 'needs_you' }),
      agent('b1', workItemUuid(2)),
      agent('c1', workItemUuid(3), { state: 'stopped', group: 'stopped', state_since: minutesAgo(90) }),
    ],
    open_asks: [ask('ask-a', { session_id: 'a1' })],
  });
}
