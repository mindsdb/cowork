import { fixtureAgent, handoffBefore, handoffPicks, missingTerminal, planAgent, signOffCase } from './factory-agent-bridge';
import { AUTH, skillLayerRoute } from './skill-layers-scenario';
import { StrictMode, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { FactoryAgentTab } from '../cowork/factory/agent/FactoryAgentTab';
import { HostedAgentChat } from '../cowork/factory/agent/HostedAgentChat';
import { LaunchChecks, LaunchRefusalNote, RefusalCard } from '../cowork/factory/launch/LaunchChecks';
import { FactoryProjectSettingsProvider } from '../cowork/factory/projectSettings/FactoryProjectSettings';
import { FactoryProjectExtraFoldersRow } from '../cowork/factory/projectSettings/FactoryProjectExtraFoldersRow';
import { FactoryProjectLibraryFolderRow } from '../cowork/factory/projectSettings/FactoryProjectLibraryFolderRow';
import { unsavedLibraryFolder } from '../cowork/factory/projectSettings/libraryFolderTesting';
import {
  EXTRA_FOLDER_REFUSAL_CODES, type ExtraFolderRefusalCode, type ProjectLibraryFolder, type ProjectPageFileOffer, type SessionEvent,
} from '../../shared/factory-contract';
import { changeLocale, useTranslation } from '../lib/i18n';
import { normalizeLocale } from '../../shared/i18n/locales';
import type { LaunchCheck } from '../../shared/factory-launch-checks';
import { FactoryAskCards, type FactoryAskCardsProps } from '../cowork/factory/asks/FactoryAskCards';
import type { FactoryAsk } from '../cowork/factory/asks/types';
import type { AskAgentRow } from '../cowork/factory/asks/askHeading';
import { usePlanRowsDraft } from '../cowork/factory/asks/askDrafts';
import { openingPlanRows, planSuggestion } from '../cowork/factory/asks/planRestart';
import { agent, ask, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../cowork/factory/inbox/inboxSnapshot';
import { WorkItemActionsProvider } from '../cowork/factory/keys/workItemActions';

/* A hosted Claude Code agent's page, and the checks and refusals the Start
   box and the next-agent ask show. The fixture’s bridge supplies a recorded
   launch so the Terminal can be viewed on its own.
   Open with `npm run dev:renderer` at /factory-agent-fixture.html;
   ?case=ended or ?case=stopped requests Review's Terminal after a restart.
   Select Terminal again to see the explanation and try Open Chat.
   ?case=elsewhere shows the same page with no evidence of a restart.
   ?case=starting shows Plan before the Terminal opens.
   ?case=exited shows the agent after it exited, ?case=exited-alone after its
   process was killed without Cowork asking (code 137), with Resume and End
   agent in its tab's header, ?case=codex-trust a Codex tab's trust step,
   ?case=checks the checks and refusals, a missing extra folder's included,
   ?case=extra-folders Project settings' Extra folders row in each state of
   R12-ExtraFolders (a capture picks, removes and saves to reach them) and
   of R12-ExtraFolders-v2-eng5707 (a capture picks ~/team-prompts, and for
   7b clicks Add anyway),
   ?case=library-folder the Library folder row before a pick and after one
   (a capture picks, and presses Save folder… for its Save dialog), with
   files its Save could make the project's pages, saved with one made, with
   a Save refused because a file changed, and with a Save folder… refused
   because the folder overlaps another project's repository at a long path,
   so the refusal's line wraps (a capture picks and presses Save folder…),
   ?lng=<code> any case in that language, drawn once its catalogs load,
   ?case=plan-restart Build's page while Cowork starts it again on the rows
   its plan's approval changed: the Restarting chip, whose title is the
   restart line, and the Terminal's note,
   ?case=plan Build's own plan as its row above its Terminal (R14-AgentTerm),
   whose Details holds the plan in full, ?case=fix-plan Review's fix plan
   there, ?case=plan-cards a Claude Code agent's own plan and question alone:
   as the rows of the agent page and the work item page, in full in the
   coordinator panel, short and long, at the narrowest width, for Review,
   after a restart and with input that didn't type, and Plan's sign-off row
   with Send back to Plan, its picks pill joined to Start build, and Stop here in
   its ⋯ menu at the narrowest width, ?case=plan-picks the
   plan ask's Effort and Ultracode rows in R7-PlanAsk's four cases
   (the second case after Use the suggestion), ?case=chat the agent's
   Chat from recorded session events, with a quiet stream, a Prompts rail too
   long to fit, and its composer with an unsent draft and one queued text,
   ?case=chat-states each panel of R14-AgentChat-States as a Chat of its own,
   ?case=sign-off-waiting and ?case=signed-off Review's page on the sync job
   at 4:41 PM while its sign-off waits, and after you signed it off at
   4:43 PM with its next turn not started (R14-AgentTerm-k3-Waiting and
   -SignedOff, drawn dark at the page's 1,100 px), ?case=signed-off&ask=page-question
   the signed-off page with an open question on the review report as its
   row over Continue, ?case=handoff-picks Plan's hand-off row at WI-A5-HandOff's
   1,120 px page with Build's picks panel open, drawn dark as the board is,
   and ?theme=dark the dark pass, in the Normal look the boards draw. The
   factory-parts browser suite serves the same fixture at /agent.html
   (e2e/factory-parts/agent.tsx). */

const params = new URLSearchParams(window.location.search);
document.body.dataset.skin = 'normal';
document.body.dataset.theme = params.get('theme') === 'dark' || signOffCase || missingTerminal || handoffPicks ? 'dark' : 'light';
const locale = normalizeLocale(params.get('lng'));
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

const CHECKS: readonly LaunchCheck[] = [
  { code: 'cli_missing', level: 'refusal' },
  { code: 'sidecar_waiting', level: 'wait' },
  {
    code: 'shell_read_failed',
    level: 'warning',
    detail: {
      reason: 'shell_failed',
      shell: '/bin/zsh',
      shellFile: '~/.zshrc',
      exit: '1',
      stderr: '~/.zshrc:12',
    },
  },
  { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } },
  { code: 'shim_missing', level: 'warning', detail: { helpers: ['cowork-mcp'] } },
];

/* The Start box's own refusals, as HostedStartNotes draws them. */
function StartBoxRefusals() {
  const { t } = useTranslation('factory');
  const noop = () => {};
  return <>
    <RefusalCard role="note" title={t('startBox.cloneTitle')} body={t('startBox.cloneBody', { agent: 'Plan' })}
      action={{ label: t('branch.noRepository.settings'), onClick: noop }} />
    {([['unsupportedWindows', 'claudeOwn'], ['unsupportedIntelMac', 'codexOwn'], ['unsupported', 'claudeMindsHub']] as const).map(([title, pick]) =>
      <RefusalCard key={title} role="note" title={t('startBox.' + title)}
        body={t('startBox.unsupportedBody', { pick: t('harnessMenu.' + pick), agent: 'Plan' })} />)}
    <RefusalCard title={t('startBox.projectReadFailed')} body={t('startBox.projectReadFailedBody')}
      action={{ label: t('startBox.retry'), onClick: noop }} />
  </>;
}

/* R12-ExtraFolders' states. Each row is a project of its own, whose list the
   sidecar answers below; a capture reaches the unsaved states by picking and
   removing. Save on "saving" never answers, and Save on a refusal's row
   answers that refusal for the last folder sent. */
const NOTES = '/Users/alex/factory-notes';
const PROMPTS = '/Users/alex/factory-prompts';
const EXTRA_FOLDER_STATES: readonly { id: string; label: string; folders: string[]; refusal?: ExtraFolderRefusalCode }[] = [
  { id: 'none', label: '1 · None yet', folders: [] },
  { id: 'picked', label: '2 · Two folders picked, not saved', folders: [] },
  { id: 'saving', label: '3 · Saving: Cowork checks each folder', folders: [NOTES] },
  { id: 'saved', label: '4 · Saved', folders: [NOTES, PROMPTS] },
  { id: 'removed', label: '5 · One removed, not saved', folders: [NOTES, PROMPTS] },
  ...EXTRA_FOLDER_REFUSAL_CODES.map((code, index) => ({
    id: code, label: `6${String.fromCharCode(97 + index)} · ${code}`, folders: [NOTES], refusal: code,
  })),
  { id: 'link-warning', label: '7a · Picked: Cowork warns before it adds the folder', folders: [NOTES] },
  { id: 'link-note', label: '7b · Added anyway: the note stays under the folder, saved or not', folders: [NOTES] },
];
/* The Library folder row's states. Each project but library-made has no
   folder saved yet, and a Save never answers, but library-changed's, which
   refuses a file that changed, so a capture can't save one. library-picked's
   plan offers no file; library-pages' and library-changed's offer the files
   of R12-Project-SaveDialog-eng5703-eng5705's 2a. library-clash's plan
   refuses the pick for its overlap with CLASH_FOLDER. */
const LIBRARY_FOLDER_STATES: readonly { id: string; label: string }[] = [
  { id: 'library-none', label: '1 · No folder picked' },
  { id: 'library-picked', label: '2 · A folder picked, not saved' },
  { id: 'library-pages', label: '3 · A folder with files that could be the project’s pages' },
  { id: 'library-made', label: '4 · Saved, with log.md made the project’s Log' },
  { id: 'library-changed', label: '5 · A Save refused: log.md changed' },
  { id: 'library-clash', label: '6 · Save folder… refused: the folder overlaps a repository of another project at a long path' },
];
/* Another project's repository with no remote, at a path long enough that
   the refusal's line wraps. */
const CLASH_FOLDER = '/Users/alex/Projects/clients/northwind-analytics/platform/services/billing-reconciliation-worker';
const libraryFolderOf = (projectId: string): ProjectLibraryFolder => projectId !== 'library-made' ? unsavedLibraryFolder(projectId)
  : { ...unsavedLibraryFolder(projectId), folder: '/Users/alex/notes/auth', saved_at: '2026-12-17T05:00:00Z',
    listed_at: '2026-12-17T05:00:01Z', project_page_files: [{ path: 'log.md', kind: 'log' }] };
const PAGE_FILE_OFFERS: readonly ProjectPageFileOffer[] = [
  { path: 'README.md', kind: 'readme', holds_text: true, sha256: '1'.repeat(64), may_take: true, project_page_path: null },
  { path: 'context.md', kind: 'context', holds_text: true, sha256: '2'.repeat(64), may_take: false, project_page_path: 'projects/auth/context.md' },
  { path: 'state.md', kind: 'state', holds_text: true, sha256: '3'.repeat(64), may_take: true, project_page_path: null },
  { path: 'log.md', kind: 'log', holds_text: false, sha256: '4'.repeat(64), may_take: true, project_page_path: null },
];
/* The Chat's recorded session: a start line, steps with and without their
   notes, a subagent's step, replies, a tray prompt, a compaction, the lines
   Cowork writes for mail and Pause's wrap-up, and enough prompts after them
   that the Prompts rail scrolls. Each event is a minute after the one before. */
const chatCase = params.get('case') === 'chat';
const CHAT_AT = Date.parse('2026-12-12T14:02:00Z');
function chatEvent(seq: number, kind: SessionEvent['kind'], data: Record<string, unknown>, partial_fields: string[] = []) {
  return { seq, at: new Date(CHAT_AT + seq * 60_000).toISOString(), session_id: fixtureAgent.sessionId, harness: 'claude_code',
    source: 'hook', prompt_id: null, kind, data, partial_fields };
}
const tool = (seq: number, tool_name: string, input: unknown, output: string | null, extra: Record<string, unknown> = {}, partial: string[] = []) =>
  chatEvent(seq, 'tool.used', { tool_name, tool_use_id: `toolu_${seq}`, success: true, input, output, ...extra }, partial);
const LONG_OUTPUT = Array.from({ length: 14 }, (_, line) => `PASS  test/billing/invoice-${line + 1}.test.ts`).join('\n');
/* A Claude Code tool's output as the sidecar stores it: the JSON that
   Python's json.dumps writes of the hook's tool_response. A cut one ends
   where the append's 8 KiB cut leaves it, inside its stdout's text. */
const shellOutput = (stdout: string) =>
  `{"stdout": ${JSON.stringify(stdout)}, "stderr": "", "interrupted": false, "isImage": false, "noOutputExpected": false}`;
const cutShellOutput = (stdout: string) => `{"stdout": ${JSON.stringify(stdout).slice(0, -1)}`;
const readOutput = (filePath: string, content: string) => {
  const lines = content.split('\n').length;
  return `{"type": "text", "file": {"filePath": ${JSON.stringify(filePath)}, "content": ${JSON.stringify(content)}, "numLines": ${lines}, "startLine": 1, "totalLines": ${lines}}}`;
};
/* The later turns: a prompt, a step and a reply each. */
const LATER_TURNS: readonly (readonly [prompt: string, tool: string, input: Record<string, string>, reply: string])[] = [
  ['Where else does a total round before the invoice adds it up?', 'Grep', { pattern: 'toFixed', path: 'src/billing' },
    'Only `taxLine()` rounds, at line 58, and it rounds the tax once per line too.'],
  ['Show me every caller of lineTotal', 'Grep', { pattern: 'lineTotal(', path: 'src' },
    'Three callers: the invoice total, the CSV export and the credit note.'],
  ['Does the CSV export read the rounded line total or the raw one?', 'Read', { file_path: 'src/billing/csvExport.ts' },
    'The rounded one, so the export and the invoice agree today.'],
  ['Check how the ledger rounds, and say whether it matches', 'Read', { file_path: 'src/ledger/round.ts' },
    'The ledger rounds half to even, once, at the posting.'],
  ['Plan the fix: one rounding at the invoice total, half to even, and keep the export in step.', 'Read', { file_path: 'src/billing/invoice.ts' },
    'Plan: keep raw line totals, round once in `invoiceTotal()`, and make the export read the raw values.'],
  ['Which currencies in our list have no minor unit?', 'Grep', { pattern: 'minorUnits: 0', path: 'src/money' },
    'JPY and KRW.'],
  ['Add a test for a ten-line invoice in JPY', 'Edit', { file_path: 'test/billing/invoice.test.ts' },
    'Added it. It fails on the old rounding and passes on the new one.'],
  ['Run the billing tests again', 'Bash', { command: 'npm test -- billing' },
    'All 15 billing tests pass.'],
  ['Keep the old rounding behind a flag for one release', 'Edit', { file_path: 'src/billing/flags.ts' },
    'The flag `legacyLineRounding` keeps the old path, off by default.'],
  ['What happens to invoices we already sent with the old totals?', 'Grep', { pattern: 'reissue', path: 'src/billing' },
    'Nothing changes for them: sent invoices keep their stored totals.'],
  ['Note the change in the billing changelog', 'Edit', { file_path: 'docs/billing/CHANGELOG.md' },
    'Noted under 4.2.'],
  ['Does the credit note need its own test?', 'Read', { file_path: 'src/billing/creditNote.ts' },
    'Yes: it calls `lineTotal()` directly, so I added a case for it.'],
  ['Run the whole suite once', 'Bash', { command: 'npm test' },
    'All 1,204 tests pass.'],
  ['Write the plan up for my approval', 'Read', { file_path: 'src/billing/invoice.ts' },
    'The plan is ready for your approval.'],
];
/* The go's start line: the sidecar's words on its first line, and the note the
   user typed on the card after it, as the hook adapters mark them. */
const START_HEAD = 'Plan on work item 3f2a1c2e (feature). Read it with work_item_get for 3f2a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f, '
  + 'and load your Factory skills plan and feature and follow them.';
const START_NOTE = 'Find where totals round, and say what "done" means.';
const START_LINE = `${START_HEAD}\n${START_NOTE}`;
const CHAT_EVENTS = [
  chatEvent(1, 'conversation.started', { opened_by: 'startup' }),
  chatEvent(2, 'turn.started', { turn_index: 1, opened_by: 'start_line', prompt: START_LINE, spans: [
    { start: 0, end: START_HEAD.length, origin: 'start_line' },
    { start: START_HEAD.length + 1, end: START_LINE.length, origin: 'typed' },
  ] }),
  tool(3, 'Read', { file_path: 'src/billing/invoice.ts' }, readOutput('src/billing/invoice.ts',
    'export function invoiceTotal(lines: Line[]): number {\n  return round(lines.reduce((sum, line) => sum + lineTotal(line), 0));\n}')),
  tool(4, 'Grep', { pattern: 'Math.round', path: 'src/billing' }, 'src/billing/invoice.ts:41\nsrc/billing/invoice.ts:96', { from_agent: true }),
  chatEvent(5, 'turn.ended', { turn_index: 1, reason: 'stop', reply: 'Totals round once per line in `lineTotal()` and again in '
    + '`invoiceTotal()`, so a ten-line invoice can drift by a cent.\n\n**Done** means one rounding, at the invoice total, with a test for the ten-line case.' }),
  chatEvent(6, 'turn.started', { turn_index: 2, opened_by: 'user', prompt: 'Use the notes below.\n\nRound half to even, as the ledger does.',
    spans: [{ start: 0, end: 20, origin: 'typed' }, { start: 22, end: 61, origin: 'tray_fence' }] }, ['prompt']),
  tool(7, 'AskUserQuestion', { answer_chars: [18] }, '{"answer_chars": [18]}'),
  tool(8, 'Bash', { command: '[redacted]' }, '[redacted]'),
  tool(9, 'Bash', { command: 'npm test -- billing', description: 'Run the billing tests' }, cutShellOutput(LONG_OUTPUT), {}, ['output']),
  tool(10, 'Edit', { file_path: 'src/billing/invoice.ts' }, null, { success: false }),
  chatEvent(11, 'compacted', { trigger: 'auto' }),
  chatEvent(12, 'turn.started', { turn_index: 3, opened_by: 'mail', prompt: 'Review: the rounding test needs a ten-line case.', spans: [] }),
  chatEvent(13, 'turn.ended', { turn_index: 3, reason: 'stop', reply: 'Added the ten-line case. All 14 billing tests pass.' }),
  ...LATER_TURNS.flatMap(([prompt, name, input, reply], index) => {
    const seq = 14 + index * 3;
    const turn = 4 + index;
    return [
      chatEvent(seq, 'turn.started', { turn_index: turn, opened_by: 'user', prompt, spans: [] }),
      tool(seq + 1, name, input, null),
      chatEvent(seq + 2, 'turn.ended', { turn_index: turn, reason: 'stop', reply }),
    ];
  }),
  chatEvent(14 + LATER_TURNS.length * 3, 'turn.started', { turn_index: 4 + LATER_TURNS.length, opened_by: 'wrap_up', prompt: null, spans: [] }),
];
/* ?case=chat-states: R14-AgentChat-States' panels, each a Chat of its own
   session, read from recorded events and grouped as the board groups them.
   A capture opens the steps the board draws open. The board's times are
   UTC wall times here, so a capture runs in UTC, with the clock fixed at
   14:32, when the Reconnecting panel's stream fails. */
const statesCase = params.get('case') === 'chat-states';
const at = (time: string) => `2026-12-12T${time}:00Z`;
function stateEvent(seq: number, time: string, kind: SessionEvent['kind'], data: Record<string, unknown>,
  { partial = [], harness = 'claude_code', source = 'hook' }: { partial?: string[]; harness?: string; source?: string } = {}) {
  return { seq, at: at(time), session_id: '', harness, source, prompt_id: null, kind, data, partial_fields: partial };
}
const prompted = (seq: number, time: string, prompt: string | null, extra: Record<string, unknown> = {}, partial: string[] = []) =>
  stateEvent(seq, time, 'turn.started', { turn_index: seq, opened_by: 'user', prompt, spans: [], ...extra }, { partial });
const used = (seq: number, time: string, tool_name: string, input: unknown, output: string | null,
  extra: Record<string, unknown> = {}, partial: string[] = []) =>
  stateEvent(seq, time, 'tool.used', { tool_name, tool_use_id: `toolu_${seq}`, success: true, input, output, from_agent: false, ...extra }, { partial });
const replied = (seq: number, time: string, reply: string | null, partial: string[] = []) =>
  stateEvent(seq, time, 'turn.ended', { turn_index: seq, reason: 'stop', reply }, { partial });
const TEST_OUT = ' ✓ src/sync/job.test.ts (9 tests) 412ms\n ✓ src/sync/writer.test.ts (3 tests) 88ms\n'
  + ' Test Files  2 passed (2)\n      Tests  12 passed (12)';
const TRAY_PROMPT = 'From my notes on “Login flake: the cookie parser throws on an empty Set-Cookie header”:\n'
  + '› the session store is down\nIs this only on staging?';
const JOB_TS = readOutput('src/sync/job.ts', 'export async function syncRecords(job: SyncJob): Promise<void> {\n  for (const page of await fetchPages(job)) await writeRows(page);\n}');
const HELD = [prompted(1, '14:31', 'Run the sync tests again'), used(2, '14:31', 'Bash', { command: 'pnpm test --filter sync' }, shellOutput(TEST_OUT)),
  replied(3, '14:32', 'All 12 sync tests pass, including the new 503 test.')];
const otelShell = (seq: number) => stateEvent(seq, '14:31', 'tool.used', { tool_name: 'shell', tool_use_id: null, success: true, input: null,
  output: null, from_agent: false }, { harness: 'codex_tab', source: 'otel' });

interface StatePanel {
  readonly id: string;
  readonly title: string;
  readonly rule: string;
  readonly harness?: 'claude_code' | 'codex_tab';
  readonly watchLevel?: string;
  /* What the read answers: the session's events, or a read that never
     answers, fails, or answers once and then fails with its stream. */
  readonly events?: readonly ReturnType<typeof stateEvent>[];
  readonly read?: 'pending' | 'failed' | 'reconnecting';
  /* The steps a capture opens, by their order in the panel. */
  readonly open?: readonly number[];
}
const STATE_GROUPS: readonly { id: string; name: string; sub: string; panels: readonly StatePanel[] }[] = [
  { id: 'items', name: 'Items', sub: 'one flat list in seq order', panels: [
    { id: 'prompt', title: 'A prompt', rule: 'turn.started · opened_by user · a Prompts entry',
      events: [prompted(1, '14:27', 'Add a test for a 503 followed by a success')] },
    { id: 'tray', title: 'A prompt from the Library tray', rule: 'a span with origin tray_fence · a Prompts entry',
      events: [prompted(1, '14:33', TRAY_PROMPT, { spans: [{ start: 0, end: TRAY_PROMPT.length, origin: 'tray_fence' }] })] },
    { id: 'reply', title: 'A reply', rule: 'turn.ended with a string reply · Markdown',
      events: [replied(1, '14:19', 'The job gives up in `fetchPage` on the first network error. My plan:\n\n'
        + '1. Retry it three times, with a longer wait each time.\n2. Make the row write an upsert on `record_id`.')] },
    { id: 'closed', title: 'A step, closed', rule: 'tool.used · the tool’s name and a short summary',
      events: [used(1, '14:20', 'Read', { file_path: 'src/sync/job.ts' }, JOB_TS),
        used(2, '14:20', 'Grep', { pattern: 'upsert', path: 'src/db' }, 'src/db/rows.ts:12'),
        used(3, '14:21', 'Bash', { command: 'pnpm test --filter sync' }, shellOutput(TEST_OUT))] },
    { id: 'open', title: 'A step, open', rule: 'opening it shows the input and the output', open: [0],
      events: [used(1, '14:21', 'Bash', { command: 'pnpm test --filter sync' }, shellOutput(TEST_OUT))] },
    { id: 'subagent', title: 'A subagent’s step', rule: 'tool.used with from_agent',
      events: [used(1, '14:22', 'Grep', { pattern: 'retry', path: 'src/jobs' }, 'src/jobs/backoff.ts:8', { from_agent: true }),
        used(2, '14:22', 'Read', { file_path: 'src/jobs/backoff.ts' },
          readOutput('src/jobs/backoff.ts', 'export const backoffMs = (attempt: number) => 2 ** attempt * 250;'), { from_agent: true })] },
  ] },
  { id: 'notes', name: 'Notes under an item', sub: 'each with Open Terminal, which only selects the Terminal section', panels: [
    { id: 'output-cut', title: 'Output cut', rule: 'partial_fields holds output', open: [0],
      events: [used(1, '14:23', 'Bash', { command: 'pnpm test --reporter verbose' },
        cutShellOutput(' ✓ sync › retries a timeout 3 times\n ✓ sync › stops after a 404\n ✓ sync › writes each row on'), {}, ['output'])] },
    { id: 'input-cut', title: 'Input cut', rule: 'partial_fields holds input', open: [0],
      events: [used(1, '14:24', 'Write', { file_path: 'src/sync/retry.ts', content: 'export async function withRetry<T>(run: () => '
        + 'Promise<T>, tries = 3): Promise<T> {\n  for (let attempt = 1; ; attempt++) {\n    try { return await ru' }, null, {}, ['input'])] },
    { id: 'prompt-cut', title: 'Prompt cut', rule: 'partial_fields holds prompt',
      events: [prompted(1, '14:44', 'Here’s the CI log from last night’s failed run:\n2026-12-11T22:14:03Z sync: fetch page 41 of 230\n'
        + '2026-12-11T22:14:33Z sync: ETIMEDOUT after 30 s\n2026-12-11T22:14:33Z sync: job failed, 40 pages wri', {}, ['prompt'])] },
    { id: 'reply-cut', title: 'Reply cut', rule: 'partial_fields holds reply',
      events: [replied(1, '14:05', 'Here is every caller of `syncRecords`, with the line each one passes its batch on:\n\n'
        + '- `src/jobs/nightly.ts`, line 18\n- `src/jobs/backfill.ts`, line 52\n\nBoth pass batches of up to 500 rows, which the wri', ['reply'])] },
    { id: 'answer-length', title: 'An answer Cowork keeps as its length',
      rule: 'AskUserQuestion, mcp__cowork__ask_user or request_user_input with answer_chars',
      events: [used(1, '14:25', 'AskUserQuestion', { answer_chars: [18] }, '{"answer_chars": [18]}')] },
    { id: 'not-stored', title: 'A command Cowork didn’t store', rule: 'input.command is "[redacted]"',
      events: [used(1, '14:26', 'Bash', { command: '[redacted]' }, '[redacted]')] },
  ] },
  { id: 'lines', name: 'Cowork lines and marks', sub: 'only the start is a Prompts entry', panels: [
    { id: 'start', title: 'The agent’s start', rule: 'opened_by start_line · only the typed or pasted spans under it · the one Prompts entry here',
      events: [prompted(1, '14:18', START_LINE, { opened_by: 'start_line', spans: [
        { start: 0, end: START_HEAD.length, origin: 'start_line' },
        { start: START_HEAD.length + 1, end: START_LINE.length, origin: 'typed' },
      ] })] },
    { id: 'wrap-up', title: 'Pause’s wrap-up', rule: 'turn.started · opened_by wrap_up',
      events: [prompted(1, '14:40', null, { opened_by: 'wrap_up' })] },
    { id: 'unseen', title: 'A turn without its prompt', rule: 'turn.started with prompt null', events: [prompted(1, '14:40', null)] },
    { id: 'mail', title: 'A turn mail opened', rule: 'opened_by mail, peer_message, task_notification or resume, with the text under it',
      events: [prompted(1, '14:41', 'Review asks: does the retry cover the 429 from the rate limiter?', { opened_by: 'mail' })] },
    { id: 'compacted', title: 'Context compacted', rule: 'compacted',
      events: [used(1, '14:28', 'Bash', { command: 'pnpm test --filter sync' }, shellOutput(TEST_OUT)),
        stateEvent(2, '14:29', 'compacted', { trigger: 'auto' }), used(3, '14:30', 'Read', { file_path: 'src/sync/job.ts' }, JOB_TS)] },
    { id: 'conversation', title: 'New conversation', rule: 'conversation.started',
      events: [replied(1, '14:43', 'The plan is ready for your approval.'), stateEvent(2, '14:50', 'conversation.started', { opened_by: 'clear' }),
        prompted(3, '15:02', 'Start on the tests first')] },
    { id: 'codex-reply', title: 'A Codex turn’s reply', rule: 'codex_tab · a Stop with no reply', harness: 'codex_tab',
      events: [prompted(1, '14:31', 'Run the sync tests again'), used(2, '14:31', 'shell', { command: 'pnpm test --filter sync' }, TEST_OUT),
        replied(3, '14:32', null)] },
  ] },
  { id: 'states', name: 'Loading, errors and what Cowork can see', sub: 'the history stays, and the Terminal keeps working', panels: [
    { id: 'first-load', title: 'First load', rule: 'placeholder turns while the first read runs', read: 'pending' },
    { id: 'load-error', title: 'Load error', rule: 'the read failed and Chat holds nothing', read: 'failed' },
    { id: 'empty', title: 'Empty', rule: 'the session has no prompts yet', events: [] },
    { id: 'reconnecting', title: 'Reconnecting', rule: 'a read failed with history held · Factory’s StaleBar', read: 'reconnecting', events: HELD },
    { id: 'agent-view', title: 'Claude Code, watching from its agent view', rule: 'claude_code at watch level agent_list',
      watchLevel: 'agent_list', events: HELD },
    { id: 'telemetry', title: 'Codex, watching from telemetry', rule: 'codex_tab at watch level telemetry', harness: 'codex_tab',
      watchLevel: 'telemetry', events: [prompted(1, '14:31', 'Run the sync tests again'), otelShell(2), otelShell(3)] },
  ] },
];
const STATE_PANELS = new Map<string, StatePanel>(STATE_GROUPS.flatMap(group => group.panels.map(panel => [`state-${panel.id}`, panel] as const)));
/* The Reconnecting panel's store epoch, so its stream is its own. */
const RECONNECTING_EPOCH = 7;
/* Its stream failed, so its reads from then on never answer. */
let reconnectingFailed = false;
/* One state panel's read: its events, a read that never answers, or a 500. */
function statesRead(sessionId: string): Promise<Response> | null {
  const panel = STATE_PANELS.get(sessionId);
  if (!panel) return null;
  if (panel.read === 'pending' || (panel.read === 'reconnecting' && reconnectingFailed)) return new Promise<Response>(() => {});
  if (panel.read === 'failed') return Promise.resolve(new Response('{}', { status: 500 }));
  const items = (panel.events ?? []).map(event => ({ ...event, session_id: sessionId }));
  return Promise.resolve(Response.json({ items, as_of_seq: items.length, epoch: panel.read === 'reconnecting' ? RECONNECTING_EPOCH : 1, more: false }));
}

function ChatStates() {
  return <main data-shot="chat-states" className="chat-states">
    <style>{`
      .chat-states { width: 1340px; margin: 0 auto; padding: 40px 0; display: flex; flex-direction: column; gap: 12px; font: 14px/1.5 var(--font-sans); color: var(--ink-2); }
      .chat-states__group { display: flex; flex-direction: column; gap: 12px; padding-bottom: 8px; }
      .chat-states__sec { margin: 18px 0 0; font-size: 16px; font-weight: 600; color: var(--ink); }
      .chat-states__sec span { margin-left: 8px; font-size: 13px; font-weight: 400; color: var(--ink-3); }
      .chat-states__grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; align-items: stretch; }
      .chat-states__panel { display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--line); border-radius: 10px; }
      .chat-states__head { display: flex; flex-direction: column; gap: 1px; padding: 9px 14px; border-bottom: 1px solid var(--line); background: var(--surface); }
      .chat-states__head b { font-size: 13px; font-weight: 600; color: var(--ink); }
      .chat-states__head span { font-size: 11.5px; color: var(--factory-ink-idle); }
      /* The board's panels hold a 404px slice of the column: its 16px sides
         stand for the column's gutter. The Prompts rail is R14-AgentChat-Outline's. */
      .chat-states__body { display: flex; height: var(--panel-body, 200px); min-height: 0; }
      .chat-states__body .chat-column { --chat-gutter: 16px; }
      .chat-states__body .factory-chat-outline { display: none; }
    `}</style>
    {STATE_GROUPS.map(group => <section key={group.id} data-group={group.id} className="chat-states__group">
      <h2 className="chat-states__sec">{group.name}<span>{group.sub}</span></h2>
      <div className="chat-states__grid">
        {group.panels.map(panel => <div key={panel.id} data-panel={panel.id} data-open={panel.open?.join(' ')} className="chat-states__panel">
          <div className="chat-states__head"><b>{panel.title}</b><span>{panel.rule}</span></div>
          <div className="chat-states__body">
            <HostedAgentChat sessionId={`state-${panel.id}`} harness={panel.harness ?? 'claude_code'} agentName="Build"
              watchLevel={panel.watchLevel ?? 'full'} watchCause={null} terminalPrompt={null} trustWait={null} recordsDeleted={false} store={null} active onOpenTerminal={() => {}} />
          </div>
        </div>)}
      </div>
    </section>)}
  </main>;
}

const chatEventsRoute = /\/api\/v1\/factory\/sessions\/([^/]+)\/events$/;
if (chatCase || statesCase || missingTerminal) {
  /* The stream opens and stays quiet, so the Chat shows what it read. The
     Reconnecting panel's stream fails once it opens. */
  window.EventSource = class extends EventTarget {
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string) {
      super();
      if (!url.includes(`after=${RECONNECTING_EPOCH}%3A`)) return;
      setTimeout(() => {
        reconnectingFailed = true;
        this.onerror?.();
      }, 50);
    }
    close() {}
  } as unknown as typeof EventSource;
}

const extraFoldersRoute = /\/api\/v1\/factory\/projects\/([^/]+)\/extra-folders$/;
const libraryFolderRoute = /\/api\/v1\/factory\/projects\/([^/]+)\/library-folder$/;
const libraryFolderPlanRoute = /\/api\/v1\/factory\/projects\/([^/]+)\/library-folder\/plan$/;
/* The Factory card's last row, off in every state. */
const sharedContextRoute = /\/api\/v1\/factory\/projects\/([^/]+)\/shared-context$/;
const workItemEventsRoute = /\/api\/v1\/factory\/work-items\/[^/]+\/events$/;
const continueRoute = /\/api\/v1\/factory\/sessions\/[^/]+\/continue$/;
const fixtureFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input, window.location.href);
  const events = chatEventsRoute.exec(url.pathname);
  if (missingTerminal && events) {
    const items = missingTerminal === 'starting' ? [] : REVIEW_CHAT;
    return Response.json({ items, as_of_seq: 40, epoch: 1, more: false });
  }
  if (missingTerminal && url.pathname.endsWith('/factory/answers')) {
    const asks = signOffCase === 'signed' ? [{ ...SIGN_OFF_ASK, state: 'answered', decision: 'sign_off',
      closed_at: today(16, 43), answered_at: today(16, 43) }] : [];
    return Response.json({ asks, next_before: null });
  }
  if (chatCase && events) {
    return Response.json({ items: CHAT_EVENTS, as_of_seq: CHAT_EVENTS.length, epoch: 1, more: false });
  }
  const read = statesCase && events ? statesRead(decodeURIComponent(events[1])) : null;
  if (read) return read;
  /* The sign-off cases read the work item's events and, once Review is
     signed off, its continue route, which finds the line due. */
  if (missingTerminal && signOffCase !== 'signed' && workItemEventsRoute.test(url.pathname)) {
    return Response.json({ items: [], as_of_seq: 40, epoch: 1, more: false });
  }
  if (signOffCase && workItemEventsRoute.test(url.pathname)) {
    return Response.json({ items: SIGN_OFF_EVENTS, as_of_seq: 40, epoch: 1, more: false });
  }
  if (signOffCase && continueRoute.test(url.pathname)) {
    return init?.method === 'POST' ? Response.json({ delivery: 'window', ask_id: SIGN_OFF_ASK.ask_id, line: 'sign_off' })
      : Response.json(signOffCase === 'signed' && !missingTerminal ? { due: true, ask_id: SIGN_OFF_ASK.ask_id, line: 'sign_off' } : { due: false, ask_id: null, line: null });
  }
  /* &before: a sidecar that serves the sign-off's Before Build starts. */
  if (handoffBefore && url.pathname.endsWith('/factory/version')) {
    return Response.json({ factory_api_version: '0123456789ab',
      factory_api_markers: ['sign-off-next-start', ...(handoffBefore === 'layers' ? ['skill-layers'] : [])] });
  }
  const scenario = handoffBefore === 'layers' ? skillLayerRoute(url) : undefined;
  if (scenario !== undefined) return Response.json(scenario);
  const shared = sharedContextRoute.exec(url.pathname);
  if (shared) return Response.json({ project_id: shared[1], enabled: false });
  const plan = libraryFolderPlanRoute.exec(url.pathname);
  if (plan && plan[1] === 'library-clash') {
    return Response.json({ detail: {
      error: 'library_folder_project_folder', project_name: 'billing-reconciliation', folder: CLASH_FOLDER,
      folder_kind: 'repository', this_project: false,
    } }, { status: 409 });
  }
  if (plan) return Response.json({ project_page_files: plan[1] === 'library-picked' ? [] : PAGE_FILE_OFFERS });
  const library = libraryFolderRoute.exec(url.pathname);
  if (library && init?.method === 'PATCH' && library[1] === 'library-changed') {
    return Response.json({ detail: { error: 'library_folder_project_pages_changed', path: 'log.md' } }, { status: 409 });
  }
  if (library) return init?.method === 'PATCH' ? new Promise<Response>(() => {}) : Response.json(libraryFolderOf(library[1]));
  const match = extraFoldersRoute.exec(url.pathname);
  const state = match && EXTRA_FOLDER_STATES.find(candidate => candidate.id === match[1]);
  if (!state) return fixtureFetch(input, init);
  if (init?.method !== 'PUT') return Response.json({ project_id: state.id, folders: state.folders });
  if (state.id === 'saving') return new Promise<Response>(() => {});
  const { folders } = JSON.parse(String(init.body)) as { folders: string[] };
  if (state.refusal) return Response.json({ detail: { code: state.refusal, folder: folders.at(-1) } }, { status: 422 });
  return Response.json({ project_id: state.id, folders });
};

/* A Claude Code agent's own plan, as its ExitPlanMode hook opens it: long
   enough to scroll. */
const PLAN = `## Retry the sync job on network errors

The sync job fails the whole run on one dropped connection. Retry the fetch, and make the write safe to repeat.

### Steps

1. Wrap \`fetchPage()\` in a retry with exponential backoff: wait 1, 2 and 4 s between three tries.
2. Stop on a **4xx**, so a bad request fails at once instead of three times.
3. Make the row write an upsert on the record id, so a retried page writes each row once.
4. Log each retry at \`warn\` with the attempt number and the status.

### Tests

- A timeout, then a success on the second try.
- A 503 three times, which fails the run with the last error.
- A 400, which fails at once without a retry.
- A retried page whose rows were half written, which ends with one row per record.

### Out of scope

- The scheduler's own retries, which stay as they are.
- Alerting, which the on-call runbook covers.`;
const FIX_PLAN = `## Handle the empty Set-Cookie header

- Treat an empty header as no cookie, not as a malformed one.
- Add a test for the third timeout.`;
/* A coordinator's plan longer than its panel's card, whose box scrolls while
   Keep planning and Approve plan stay in view under it. */
const LONG_PLAN = `## Split the release notes work into two items

The notes item covers both the changelog and the upgrade guide, and each needs its own reviewer.

${Array.from({ length: 14 }, (_, index) => `${index + 1}. Move section ${index + 1} of the upgrade guide to the new item, with its links.`).join('\n')}

### After the split

- Link each item from the other.
- Keep the original title on the changelog item.`;
const opened = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
/* Review's work item is at its Fix plan step, which names its plan a fix plan. */
const ITEM = workItem(12, { title: 'Add retry to the sync job',
  ...(planAgent === 'review' && { flow_step: 'review' as const, agent_step: 'fix_plan' }) });
const planAsk = (fields: Partial<FactoryAsk> = {}): FactoryAsk => ask('plan-12', {
  kind: 'plan_review', source: 'hook', harness: 'claude_code', handoff: null, session_id: fixtureAgent.sessionId,
  agent_name: fixtureAgent.name, work_item_id: ITEM.id, summary: 'ExitPlanMode', plan: PLAN, opened_at: opened(2), opened_seq: 9,
  storeEpoch: 1, ...fields,
});
const estimatedPlan = () => planAsk({ estimate_text: '3 to 6 h of build after approval' });
const splitPlan = () => planAsk({ source: 'sidecar', harness: 'codex_tab', estimate_text: '2 to 3 h',
  handoff: { kind: 'plan', flow_agent: 'build', report_written: true },
  parts: [{ label: 'Retry transient errors', behavior: 'Try the request again with backoff.', repository_ids: [], low_hours: 1, high_hours: 2 },
    { label: 'Make the write safe to repeat', behavior: 'Reuse the same record ID on each attempt.', repository_ids: [], low_hours: 0.5, high_hours: 1 }] });
const questionAsk = (fields: Partial<FactoryAsk> = {}): FactoryAsk => ask('question-12', {
  kind: 'question', source: 'hook', harness: 'claude_code', session_id: fixtureAgent.sessionId, agent_name: fixtureAgent.name,
  work_item_id: ITEM.id, summary: 'AskUserQuestion', opened_at: opened(3), opened_seq: 8, storeEpoch: 1,
  questions: [{ text: 'Back off exponentially, or retry every 30 seconds?', multi_select: false, is_other: true, options: [
    { label: 'Exponential', description: 'Wait 1, 2 and 4 s between three tries.' },
    { label: 'Every 30 s', description: 'Simpler, but a long outage takes three full waits.' }] }],
  ...fields,
});
const buildRow: AskAgentRow = { name: 'build-12', flow_agent: 'build', pick: { model: 'claude-opus-5-5', effort: 'xhigh', launch_mode: 'own_login' }, step: 'plan' };
const reviewRow: AskAgentRow = { name: 'review-12', flow_agent: 'review', pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' }, step: 'fix_plan' };
const coordinatorRow: AskAgentRow = { name: 'coord-1', flow_agent: 'coordinator' };
const noop = () => {};
/* A close that never begins: the fixtures show the hand-off's buttons only. */
const closeNothing = () => false;
const answerNothing = async () => {};
/* Plan's sign-off in a work item that runs Build and Review, in the hand-off
   board's order: Send back to Plan, then Build's picks joined to Start build ⌘↵,
   then ⋯ with Stop here. Build's sign-off before its draft PR opens no next
   agent, so its Open draft PR has no picks. */
/* Build's effort: Xhigh in D-NextMore-Line-eng5314-r2's state (&before=layers), else High. */
const buildEffort = handoffBefore === 'layers' ? 'xhigh' : 'high';
const handoffAsk = (fields: Partial<FactoryAsk> = {}): FactoryAsk => ask('handoff-12', {
  kind: 'sign_off', source: 'sidecar', session_id: fixtureAgent.sessionId, agent_name: 'Plan', work_item_id: ITEM.id,
  summary: '# Add retry to the sync job\n\nRetry the fetch, and make the write safe to repeat.', opened_at: opened(4), opened_seq: 10, storeEpoch: 1,
  /* The folder Build starts in, whose settings &before reads. */
  ...(handoffBefore && { agent_folder: { path: '/Users/alex/.cowork-factory/worktrees/fix-flaky-login-test', base_ref: 'main' } }),
  ...(handoffBefore === 'layers' && { project_id: AUTH.id }),
  handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false, then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work',
    next_pick: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: buildEffort, ultracode: false },
    /* &before: the line Build starts with, the boards' words. */
    ...(handoffBefore && { next_start_line_heads: {
      claude_code: 'Build on work item 3f9a1c2e (small fix). Read it with work_item_get for 3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f.' } }) },
    /* Plan suggested Build's effort, which the picks panel tags (WI-A5-HandOff). */
    suggested: { harness: 'claude_code', model: 'claude-opus-5-5', effort: buildEffort, ultracode: false } },
  ...fields,
});
const draftPrHandoffAsk = (): FactoryAsk => handoffAsk({ agent_name: 'Build', summary: 'Retry the fetch, with the write made safe to repeat.',
  handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true, then: { next_agent: null, goes_on: 'draft_pr', send_back_to: 'build', next_pick: null } } });
const handoffSnapshot = snapshot({ work_items: [handoffBefore === 'layers' ? { ...ITEM, project_id: AUTH.id, work_kind: 'feature' as const } : ITEM] });

/* How a frame shows its asks: as the agent page's rows, the work item
   page's rows, or the coordinator panel's cards. */
interface FrameView {
  row?: AskAgentRow;
  inAgentView?: boolean;
  layout?: FactoryAskCardsProps['layout'];
}

/* The asks alone, each at the width a view gives it. */
function PlanCards() {
  const frame = (label: string, width: number, asks: FactoryAsk[], { row = buildRow, inAgentView = true, layout = 'rows' }: FrameView = {}) =>
    <section key={label} data-state={label} style={{ display: 'grid', gap: 6, width, alignContent: 'start' }}>
      <p className="font-body text-xs text-ink-3 m-0">{label} · {width}px</p>
      <FactoryAskCards layout={layout} asks={asks} inAgentView={inAgentView} agentRow={() => row} workItemTitle={() => ITEM.title}
        onAnswer={answerNothing} onOpenTerminal={noop} onOpenAgent={noop} />
    </section>;
  const workItemPage: FrameView = { inAgentView: false };
  const coordinatorPanel: FrameView = { row: coordinatorRow, layout: 'cards' };
  return <main data-shot="plan-cards" style={{ display: 'flex', flexWrap: 'wrap', gap: 24, padding: 30, alignItems: 'start' }}>
    {frame('1 · Agent page: the plan as its row', 680, [estimatedPlan()])}
    {frame('2 · Work item page: the plan as its row', 680, [estimatedPlan()], workItemPage)}
    {frame('3 · Review: the fix plan as its row', 680, [planAsk({ plan: FIX_PLAN, opened_at: opened(34) })], { ...workItemPage, row: reviewRow })}
    {frame('4 · Narrowest: the row', 300, [estimatedPlan()])}
    {frame('5 · Coordinator panel: its own plan in full', 360, [planAsk({ work_item_id: null, plan: FIX_PLAN })], coordinatorPanel)}
    {frame('6 · Coordinator panel: a long plan', 360, [planAsk({ work_item_id: null, plan: LONG_PLAN })], coordinatorPanel)}
    {frame('7 · Narrowest: the coordinator’s plan in full', 300, [planAsk({ work_item_id: null })], coordinatorPanel)}
    {frame('8 · After a sidecar restart: Terminal only', 680, [planAsk({ answerable_in: ['tab'] })], workItemPage)}
    {frame('9 · Approved, input not typed', 680, [planAsk({ state: 'answered', decision: 'plan_accepted',
      untypedNote: { note: 'Run the migration before the deploy.', outcome: { kind: 'refused', refusal: 'no_agent' } } })])}
    {frame('10 · A question: one click answers', 680, [questionAsk()], workItemPage)}
    {frame('11 · Two questions: Answer opens Details', 680, [questionAsk({ questions: [questionAsk().questions[0],
      { text: 'Which branches?', multi_select: true, is_other: true,
        options: [{ label: 'main', description: null }, { label: 'release', description: null }] }] })], workItemPage)}
    {frame('12 · Narrowest: a question', 300, [questionAsk()], workItemPage)}
    {frame('13 · Coordinator panel: its own question in full', 360, [questionAsk({ work_item_id: null })], coordinatorPanel)}
    {frame('14 · Build plan with estimate', 556, [planAsk({ estimate_text: '2 to 3 h' })], { layout: 'cards' })}
    {frame('15 · Split Build plan with estimate', 556, [splitPlan()], { layout: 'cards' })}
    {frame('16 · Narrowest: plan without an estimate', 300, [planAsk()])}
    <InboxSnapshotProvider key="handoff" value={handoffSnapshot}>
      <WorkItemActionsProvider value={{ close: closeNothing }}>
        {frame('17 · Narrowest: the hand-off row', 300, [handoffAsk()], workItemPage)}
        {frame('18 · The hand-off row', 680, [handoffAsk()], workItemPage)}
        {frame('19 · The hand-off card', 556, [handoffAsk()], { layout: 'cards' })}
        {frame('20 · Build’s hand-off before its draft PR', 680, [draftPrHandoffAsk()], workItemPage)}
      </WorkItemActionsProvider>
    </InboxSnapshotProvider>
  </main>;
}

/* WI-A5-HandOff: Plan's hand-off row on the work item page, at the board's
   1,120 px page beside its 320 px side bar, with Build's picks panel open
   under the joined control. The frame opens the pill once it renders. */
const HANDOFF_PICKS_FRAME = '21 · Plan’s hand-off with Build’s picks open';
function HandOffPicksOpen() {
  return <main data-shot="handoff-picks" style={{ padding: 30, minHeight: 560 }}>
    <InboxSnapshotProvider value={handoffSnapshot}>
      <WorkItemActionsProvider value={{ close: closeNothing }}>
        <section data-state={HANDOFF_PICKS_FRAME} style={{ display: 'grid', gap: 6, width: 1120, alignContent: 'start' }}>
          <p className="font-body text-xs text-ink-3 m-0">{HANDOFF_PICKS_FRAME} · 1120px</p>
          <FactoryAskCards layout="rows" asks={[handoffAsk()]} inAgentView={false} agentRow={() => buildRow} workItemTitle={() => ITEM.title}
            workItemMode={handoffBefore ? () => 'manual' : undefined} onAnswer={answerNothing} onOpenTerminal={noop} onOpenAgent={noop} />
        </section>
      </WorkItemActionsProvider>
    </InboxSnapshotProvider>
  </main>;
}
if (handoffPicks) {
  const openPicks = new MutationObserver(() => {
    const pill = document.querySelector<HTMLButtonElement>(`[data-state="${HANDOFF_PICKS_FRAME}"] .factory-ask__next-picks:not(:disabled)`);
    if (!pill) return;
    openPicks.disconnect();
    pill.click();
  });
  openPicks.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
}

/* A work item's asks in Auto, whose rows carry a tag, beside the same rows in
   Manual: at the width of the work item page's left half in a 1440px window,
   in the narrowest split pane, and with room for every part. */
const AUTO_ROW_WIDTHS = [520, 300, 900];
const permissionAsk = (fields: Partial<FactoryAsk> = {}): FactoryAsk => ask('permission-12', {
  kind: 'permission', source: 'hook', harness: 'claude_code', session_id: fixtureAgent.sessionId, agent_name: fixtureAgent.name,
  work_item_id: ITEM.id, summary: 'Bash', opened_at: opened(4), opened_seq: 7, storeEpoch: 1,
  grant: { type: 'command', command: 'make deploy', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] }, ...fields,
});
function AutoRows() {
  const asks = [questionAsk(), permissionAsk(), estimatedPlan(),
    questionAsk({ ask_id: 'question-tab', answerable_in: ['tab'] }), permissionAsk({ ask_id: 'permission-tab', answerable_in: ['tab'] })];
  return <main data-shot="auto-rows" style={{ display: 'flex', flexWrap: 'wrap', gap: 24, padding: 30, alignItems: 'start' }}>
    {AUTO_ROW_WIDTHS.flatMap(width => (['auto', 'manual'] as const).map(mode =>
      <section key={mode + width} data-state={`${mode} ${width}`} style={{ display: 'grid', gap: 6, width, alignContent: 'start' }}>
        {asks.map(row => <FactoryAskCards key={row.ask_id} layout="rows" asks={[row]} agentRow={() => buildRow} workItemTitle={() => ITEM.title}
          workItemMode={() => mode} onAnswer={answerNothing} onOpenTerminal={noop} onOpenAgent={noop} />)}
      </section>))}
  </main>;
}

/* R7-PlanAsk: Build's own plan with its Effort and Ultracode rows,
   at the board's 345px card. Build runs at Xhigh with Ultracode on. The
   first two plans suggest High with Ultracode off: the first opens on what
   Build runs at with the suggestion under the rows, and the second shows the
   rows after Use the suggestion. The third suggests what Build runs at, and
   the fourth is a Codex · MindsHub Build's plan, which says its effort as
   text. */
const RUNS_XHIGH = { running_effort: 'xhigh', running_ultracode: true } as const;
const codexBuildPlan = ask('codex-plan-12', {
  kind: 'plan_review', source: 'sidecar', harness: 'codex_engine', session_id: 'build-codex-12', agent_name: 'build-12',
  work_item_id: ITEM.id, summary: 'Retry the sync job on network errors.', plan: 'Retry the sync job on network errors.', parts: [],
  handoff: { kind: 'plan', flow_agent: 'build', report_written: false }, answerable_in: ['inbox'], opened_at: opened(2), opened_seq: 11,
  storeEpoch: 1,
});
/* The card after the user's Use the suggestion: its rows draft, which every
   copy of the card shares (askDrafts), holds the plan's suggestion, as the
   button's click leaves it. */
function SuggestionUsed({ ask: used, children }: { ask: FactoryAsk; children: ReactNode }) {
  const [, setRows] = usePlanRowsDraft(used);
  useEffect(() => {
    const suggestion = used.plan_picks ? planSuggestion(used.plan_picks, openingPlanRows(used.plan_picks)) : null;
    if (suggestion) setRows(suggestion.rows);
  }, [used, setRows]);
  return children;
}
const suggestsHighPlan = (ask_id: string, opened_seq: number) => planAsk({ ask_id, opened_seq, plan: FIX_PLAN,
  plan_picks: { ...RUNS_XHIGH, suggested_effort: 'high', suggested_ultracode: false } });
const usedPlan = suggestsHighPlan('plan-used', 22);
function PlanPicksCards() {
  const frame = (label: string, asks: FactoryAsk[], row: AskAgentRow = buildRow) =>
    <section key={label} data-state={label} style={{ display: 'grid', gap: 6, width: 345, alignContent: 'start' }}>
      <p className="font-body text-xs text-ink-3 m-0">{label}</p>
      <FactoryAskCards layout="cards" asks={asks} inAgentView agentRow={() => row} workItemTitle={() => ITEM.title}
        onAnswer={answerNothing} onOpenTerminal={noop} onOpenAgent={noop} />
    </section>;
  return <main data-shot="plan-picks" style={{ display: 'grid', gap: 24, padding: 24, width: 'max-content', alignContent: 'start' }}>
    {frame('The plan suggests a lower effort than Build runs at', [suggestsHighPlan('plan-high', 21)])}
    <SuggestionUsed key="used" ask={usedPlan}>{frame('You use the suggestion', [usedPlan])}</SuggestionUsed>
    {frame('The plan suggests what Build already runs at', [planAsk({ ask_id: 'plan-same', opened_seq: 23, plan: FIX_PLAN,
      plan_picks: { ...RUNS_XHIGH, suggested_effort: 'xhigh', suggested_ultracode: true } })])}
    {frame('A Codex agent’s plan: no Ultracode row', [codexBuildPlan], { ...buildRow, pick: { model: 'gpt-sol-6-1', effort: 'high' } })}
  </main>;
}

/* Review's page on the sync job at its Sign-off step, the third of five
   agents: needing your sign-off since 4:39 PM, or signed off at 4:43 PM
   and idle at its prompt. The times fall on the day the fixture opens, so
   the page words them as times, as the boards draw them. */
const today = (hours: number, minutes: number) => {
  const at = new Date();
  at.setHours(hours, minutes, 0, 0);
  return at.toISOString();
};
const REVIEW_CHAT = [
  prompted(2, '16:18', 'Which errors should the sync job retry?'),
  used(3, '16:19', 'Read', { file_path: 'src/sync/job.ts' }, JOB_TS),
  replied(4, '16:21', 'Retry timeouts and temporary server errors. A 400 means the request itself needs to change, so the job should return that error immediately.\n\n'
    + 'The delay doubles on each attempt. I’d cap it so a slow server can’t hold up the queue for too long.'),
  prompted(5, '16:24', 'Cap the delay at four seconds and check that the job never retries a 400.'),
  replied(6, '16:39', 'I capped the delay at four seconds. The new test confirms the job stops after the first 400.\n\n'
    + 'All 14 sync tests passed. I pushed the fix to `feat/add-retry-sync-job`.'),
].map(event => ({ ...event, session_id: fixtureAgent.sessionId, at: today(16, new Date(event.at).getUTCMinutes()) }));
const SYNC_JOB = workItem(12, { title: 'Add retry to the sync job', work_kind: 'feature', flow_step: 'review', agent_step: 'sign_off',
  branch: 'feat/add-retry-sync-job', session_ids: ['plan', 'build', fixtureAgent.sessionId, 'answer', 'backoff'] });
const SIGN_OFF_ASK = ask('review-sign-off', {
  kind: 'sign_off', source: 'sidecar', session_id: fixtureAgent.sessionId, agent_name: 'Review', work_item_id: SYNC_JOB.id,
  handoff: { kind: 'sign_off', flow_agent: 'review', report_written: true }, answerable_in: ['inbox', 'tab'],
  summary: 'Review pushed 2 fixes to PR #812. Sign it off, or send it back with a note.', opened_at: today(16, 39), opened_seq: 21, storeEpoch: 1,
});
/* A question on Review's report, which holds no agent, so Review stays idle
   and Continue shows under its row. */
const PAGE_QUESTION = signOffCase === 'signed' && params.get('ask') === 'page-question' ? ask('review-report-question', {
  kind: 'question', source: 'sidecar', session_id: fixtureAgent.sessionId, agent_name: 'Review', work_item_id: SYNC_JOB.id,
  summary: 'Keep the 30 s cap on the backoff?', page_id: 'review-report', page_title: 'Review report', line: 14, item_key: 'q1',
  questions: [{ text: 'Keep the 30 s cap on the backoff?', options: [], multi_select: false, is_other: true }],
  opened_at: today(16, 44), opened_seq: 23, storeEpoch: 1,
}) : null;
const SIGN_OFF_ASKS = signOffCase === 'waiting' ? [SIGN_OFF_ASK] : PAGE_QUESTION ? [PAGE_QUESTION] : [];
const signOffEvent = (seq: number, kind: string, at: string, data: Record<string, unknown>) => ({
  seq, kind, at, session_id: fixtureAgent.sessionId, work_item_id: SYNC_JOB.id, harness: 'claude_code', source: 'sidecar', data,
});
const SIGN_OFF_EVENTS = [
  signOffEvent(21, 'ask.opened', today(16, 39), { ask_id: 'review-sign-off', kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'review' } }),
  ...(signOffCase === 'signed'
    ? [signOffEvent(22, 'ask.answered', today(16, 43), { ask_id: 'review-sign-off', decision: 'sign_off', continue_line: true })] : []),
];
const startingItem = workItem(18, { title: 'Fix the flaky login test', work_kind: 'feature', flow_step: 'start_work', agent_step: null,
  session_ids: [fixtureAgent.sessionId] });
const signOffPage = missingTerminal === 'starting' ? snapshot({
  work_items: [startingItem],
  sessions: [agent(fixtureAgent.sessionId, startingItem.id, { name: 'Plan', flow_agent: 'start_work', state: 'starting',
    line_code: 'starting', launch_seq: 1, conversation_count: 0 })],
}) : signOffCase ? snapshot({
  work_items: [missingTerminal === 'ended' || missingTerminal === 'elsewhere'
    ? { ...SYNC_JOB, state: 'done', closed_reason: 'done' }
    : missingTerminal === 'stopped' ? { ...SYNC_JOB, agent_step: 'push_fixes' } : SYNC_JOB],
  sessions: [
    agent('plan', SYNC_JOB.id, { name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done', launched_at: today(9, 14) }),
    agent('build', SYNC_JOB.id, { group: 'ended', state: 'done', launched_at: today(9, 52) }),
    agent(fixtureAgent.sessionId, SYNC_JOB.id, { name: fixtureAgent.name, flow_agent: 'review', launched_at: today(15, 31),
      ...(signOffCase === 'stopped'
        ? { group: 'stopped', state: 'stopped', line_code: 'stopped', action_code: 'resume', launch_seq: 1, state_since: today(16, 43) }
        : missingTerminal
        ? { group: 'ended', state: 'done', line_code: 'ended_by_user', launch_seq: 1, state_since: today(16, 43) }
        : signOffCase === 'waiting'
        ? { group: 'needs_you', state: 'needs_you', line_code: 'needs_you', state_since: today(16, 39) }
        : { group: 'idle', state: 'idle', line_code: 'idle', state_since: today(16, 43) }) }),
    agent('answer', SYNC_JOB.id, { harness: 'anton', name: 'Ask about retry limits', group: 'idle', state: 'idle', launched_at: today(15, 57) }),
    agent('backoff', SYNC_JOB.id, { harness: 'anton', name: 'Ask about the backoff cap', launched_at: today(16, 38) }),
  ],
  open_asks: SIGN_OFF_ASKS,
}) : null;

/* Build's or Review's page, with its own plan waiting above the Terminal. */
const planPage = planAgent ? snapshot({
  work_items: [ITEM],
  sessions: [agent(fixtureAgent.sessionId, ITEM.id, { name: planAgent + '-12', flow_agent: planAgent,
    pick: (planAgent === 'review' ? reviewRow : buildRow).pick ?? null, group: 'needs_you', state: 'needs_you', state_since: opened(2) })],
}) : null;
const planCards = planAgent === 'review' ? [planAsk({ plan: FIX_PLAN })] : [estimatedPlan()];

function ExtraFolderStates() {
  return <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
    skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}>
    <main data-shot="extra-folders" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 682px)', gap: '16px 16px', padding: 30, alignItems: 'start' }}>
      {EXTRA_FOLDER_STATES.map(state => <section key={state.id} data-state={state.id} style={{ display: 'grid', gap: 6 }}>
        <p className="font-body text-xs text-ink-3 m-0">{state.label}</p>
        <div className="divide-y divide-line rounded-md border border-solid border-line bg-surface px-3">
          <FactoryProjectExtraFoldersRow projectId={state.id} />
        </div>
      </section>)}
    </main>
  </FactoryProjectSettingsProvider>;
}

const page = params.get('case') === 'plan-cards' ? <PlanCards /> : handoffPicks ? <HandOffPicksOpen /> : params.get('case') === 'auto-rows' ? <AutoRows /> : params.get('case') === 'plan-picks' ? <PlanPicksCards />
  : params.get('case') === 'anton-version' ? (
  <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
    skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}} onOpenBackendSettings={() => {}}>
    <main style={{ padding: 24, maxWidth: 560 }} data-shot="anton-version">
      <LaunchRefusalNote agent="Build" harness="anton"
        refusal={{ code: 'anton_too_old', problem: 'too_old', installed: '2.26.12.10.1rc4', required: '2.26.12.10.1rc5' }} />
    </main>
  </FactoryProjectSettingsProvider>
) : params.get('case') === 'setup' ? (
  <main style={{ padding: 24, maxWidth: 560 }} data-shot="setup-failure">
    <LaunchRefusalNote agent="Plan" harness="claude_code" refusal={{ code: 'setup_failed', output: 'Repository setup exited with code 1.', timedOut: false }}
      onRetry={() => {}} onStartAnyway={() => {}} />
  </main>
) : params.get('case') === 'checks' ? (
  <main style={{ padding: 32, maxWidth: 640, display: 'grid', gap: 24 }}>
    <section data-shot="launch-checks">
      <LaunchChecks checks={CHECKS} agent="Plan" heading onRetry={() => {}} />
    </section>
    <section data-shot="launch-refusals" style={{ display: 'grid', gap: 8 }}>
      <LaunchRefusalNote refusal={{ code: 'go_refused', go: 'go_used' }} agent="Plan" harness="claude_code" />
      <LaunchRefusalNote refusal={{ code: 'launch_failed', reason: 'worktree_failed' }} agent="Plan" harness="claude_code" onRetry={() => {}} />
      <LaunchRefusalNote refusal={{ code: 'go_unanswered' }} agent="Plan" harness="claude_code" onRetry={() => {}} />
    </section>
    <section data-shot="start-box-refusals" style={{ display: 'grid', gap: 8 }}>
      <StartBoxRefusals />
    </section>
    {/* D-Refusals' card for a missing extra folder: under the Start box,
        with Retry, and on an answered ask, without. */}
    <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
      skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}>
      <section data-shot="extra-folder-refusal" style={{ display: 'grid', gap: 8, maxWidth: 456 }}>
        <LaunchRefusalNote refusal={{ code: 'extra_folder_unavailable', folder: '/Users/alex/factory-notes' }} agent="Build"
          harness="claude_code" projectId="auth" onRetry={() => {}} />
        <LaunchRefusalNote refusal={{ code: 'launch_failed', reason: 'extra_folder_unavailable' }} agent="Build"
          harness="claude_code" projectId="auth" />
      </section>
    </FactoryProjectSettingsProvider>
  </main>
) : (
  <main data-shot={params.get('case') === 'exited-alone' ? 'agent-exited-alone' : params.get('case') === 'codex-trust' ? 'agent-codex-trust'
    : params.get('case') === 'plan-restart' ? 'agent-plan-restart'
    : planPage || signOffPage ? 'agent-' + params.get('case') : chatCase ? 'agent-chat' : 'agent-page'}
    style={{ height: planPage || signOffPage ? '100vh' : 620, width: missingTerminal ? 'min(1100px, 100vw)' : 1100, display: 'flex', border: '1px solid var(--line)' }}>
    <FactoryAgentTab sessionId={fixtureAgent.sessionId} section={chatCase ? 'chat' : 'terminal'} active receipt={missingTerminal ? null : fixtureAgent}
      inbox={{ load: { snapshot: planPage ?? signOffPage, loading: false, stale: false, failed: false, live: (planPage ?? signOffPage) !== null,
        syncedAt: null, retry() {} },
        latest: [], asks: planPage ? planCards : SIGN_OFF_ASKS, answer: async () => undefined }}
      onBack={() => {}} onOutcome={() => {}} />
  </main>
);

/* Each row sits on Project settings' surface, as it does in the dialog. */
function LibraryFolderStates() {
  return <main data-shot="library-folder" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 682px)', gap: '16px 16px', padding: 30, alignItems: 'start' }}>
    {LIBRARY_FOLDER_STATES.map(state => <section key={state.id} data-state={state.id} style={{ display: 'grid', gap: 6 }}>
      <p className="font-body text-xs text-ink-3 m-0">{state.label}</p>
      <div className="divide-y divide-line rounded-md border border-solid border-line bg-surface px-3">
        <FactoryProjectLibraryFolderRow projectId={state.id} projectName="auth" />
      </div>
    </section>)}
  </main>;
}

void (locale ? changeLocale(locale) : Promise.resolve()).then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>{params.get('case') === 'extra-folders' ? <ExtraFolderStates />
    : params.get('case') === 'library-folder' ? <LibraryFolderStates />
    : statesCase ? <ChatStates /> : page}</StrictMode>,
));
