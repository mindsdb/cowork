/* Both ways for a stopped coordinator's process: whether its Claude Code
   process still runs after the sidecar's Stop answer listed it, at the base
   and here, cell by cell. Each cell launches a coordinator through the real
   launcher, plays the user's keys through the real key counter, draws a
   screen, and hands the real agent stops one Stop answer.

   The base column is __fixtures__/stopped-process-both-ways-119b17d05.json,
   which this file wrote in an export of that commit, the factory-m0 commit
   the branch starts from (STOPPED_PROCESS_BOTH_WAYS_OUT names the file to
   write). There no Stop ends a process. This file imports nothing the change
   adds, and calls what it adds only where it is there, so it runs unchanged
   at the base. The bar:

   - Must end: a coordinator at an empty box, whatever the user typed and
     cleared or sent long ago and in whichever vim mode, and one whose box
     holds only a prompt of Cowork's that Claude Code put back after a stop
     cut its turn.
   - Must stay: the user's unsent text, a turn, a dialog, a key or an Enter
     just pressed, a screen Cowork can't read, a coordinator the sidecar no
     longer reads Stopped, and every agent the answer doesn't list. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import type { GoCheckAnswer, SessionState } from '../../shared/factory-contract';
import { coordinatorLine } from '../../shared/factory-send-queue';
import { wireAgentList } from './agent-list';
import type { ScreenRead } from './claude-screen';
import type { LaunchClient } from './launch-client';
import { createFactoryLauncher, type FactoryLauncherDeps, type PtyHost, type PtyHostMessage } from './launcher';
import { claudeConfigLocations, readClaudePermissionKeys } from './permission-keys';
import { createRedirectCounter } from './redirects';
import { createTypingTurns } from './tray-send';

const BASE_COMMIT = '119b17d05';
const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000007';
const FOOTER = '  ⏸ manual mode on · ? for shortcuts';
const DIALOG_FOOTER = '  Esc to cancel';
const DRAFT = 'ask the build agent';
const PREPARE = coordinatorLine('coordinator_prepare', '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c');
const SUGGEST = coordinatorLine('coordinator_suggest', '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c');

type Step = { readonly user: string } | { readonly wait: number };
const LONG_AGO = { wait: 60_000 } as const;

interface Cell {
  readonly steps?: readonly Step[];
  readonly box?: string;
  readonly footer?: string;
  readonly unread?: true;
  readonly turnRuns?: true;
  readonly state?: SessionState;
  readonly unlisted?: true;
  /* Claude Code's config sets vim's keys, and the screen shows normal mode. */
  readonly vim?: true;
  /* A fixed line that the send queue typed into the tab before the stop. */
  readonly fixedLine?: string;
}

const ENDS: Readonly<Record<string, Cell>> = {
  'an empty box, with no key at all': {},
  'words typed, then deleted': { steps: [{ user: 'ok' }, { user: '\x7f' }, { user: '\x7f' }, LONG_AGO] },
  'words cleared with Ctrl+C': { steps: [{ user: DRAFT }, { user: '\x03' }, LONG_AGO] },
  'a command sent a minute ago': { steps: [{ user: '/cost' }, { user: '\r' }, LONG_AGO] },
  "Resume's prompt, put back by the stop": { box: 'continue' },
  "the pause's request, put back by the stop": { box: 'Write your resume card, then stop.' },
  "the launch's start line, put back by the stop": { box: 'Coordinate.' },
  "an empty box in vim's normal mode": { vim: true },
  "New work item's line, put back by the stop": { fixedLine: PREPARE, box: PREPARE },
  "Capture's line, put back by the stop": { fixedLine: SUGGEST, box: SUGGEST },
};

const STAYS: Readonly<Record<string, Cell>> = {
  "the user's words after New work item's line": { fixedLine: PREPARE, steps: [{ user: ' today' }, LONG_AGO], box: PREPARE + ' today' },
  "text the user has not sent, in vim's normal mode": { vim: true, steps: [{ user: DRAFT }, LONG_AGO], box: DRAFT },
  'text the user has not sent': { steps: [{ user: DRAFT }, LONG_AGO], box: DRAFT },
  'a command the user has not sent': { steps: [{ user: '/model' }, LONG_AGO], box: '/model' },
  "the user's own prompt, put back by the stop": { steps: [{ user: DRAFT }, { user: '\r' }, LONG_AGO], box: DRAFT },
  "the user's words after Resume's prompt": { steps: [{ user: ' with the plan' }, LONG_AGO], box: 'continue with the plan' },
  'a key half a second ago': { steps: [{ user: 'x' }, { user: '\x7f' }, { wait: 500 }] },
  'an Enter two seconds before the end': { steps: [{ user: 'go on' }, { user: '\r' }, { wait: 2_000 }] },
  'a dialog on screen': { footer: DIALOG_FOOTER },
  'a turn on screen': { turnRuns: true },
  'a screen Cowork cannot read': { unread: true },
  'a turn the sidecar heard of since': { state: 'working' },
  'a Resume that waits at its prompt': { state: 'starting' },
  'an agent the answer does not list': { unlisted: true },
};

interface Outcome { readonly cell: string; readonly runs: boolean; readonly settled: boolean }

const go: GoCheckAnswer = {
  session_id: SESSION, launch_seq: 41, name: 'coordinator', flow_agent: 'coordinator', work_item_id: null, harness: 'claude_code',
  launch_mode: 'own_login', model: 'claude-sonnet-5-5', effort: 'high', ultracode: false, mode: 'manual', permission_mode: null,
  start_line: 'Coordinate.', memory_md: '# Rules\n', auto_memory_directory: null, plugin_skills: [], sideload_locked: false, hooks_locked: false,
  extra_folders: [], claude_trust: { trusted_resources: [], declined_resources: [], trusted_folders: [], declined_folders: [] },
  library_folders: [], read_folders: [],
};

async function run(name: string, cell: Cell): Promise<Outcome> {
  let skipped = 1_000_000;
  const clock = () => skipped + performance.now();
  const row = (text: string) => [{ text, dim: false }];
  const rule = row('─'.repeat(102));
  const screen: ScreenRead = cell.unread ? { kind: 'unread', reason: 'no_mirror' } : { kind: 'read', screen: { cols: 102, rows: [
    row(cell.turnRuns ? '✻ Thinking… (12s · esc to interrupt)' : '⏺ Ready.'), [], rule, row('❯ ' + (cell.box ?? '')), rule,
    row(cell.turnRuns ? FOOTER + ' · esc to interrupt' : cell.footer ?? FOOTER), [],
  ] } };
  let running = false;
  const host = (): PtyHost => {
    const listeners: ((message: PtyHostMessage) => void)[] = [];
    return {
      start() { running = true; for (const listener of listeners) listener({ type: 'started', pid: 4242 }); },
      write() {}, writeWithReceipt: async () => ({ writtenAt: new Date(0).toISOString() }), readScreen: async () => screen,
      updateRestoreWatch() {}, resize() {}, stop() { running = false; },
      hangUp() { running = false; for (const listener of listeners) listener({ type: 'exit', exitCode: 129 }); },
      onMessage(listener) { listeners.push(listener); }, onGone() {},
    };
  };
  const redirects = createRedirectCounter({
    now: () => new Date(Date.parse('2026-12-24T10:00:00Z') + clock()), monotonicNow: clock, origin: () => 'http://127.0.0.1:26866',
    headers: () => ({}), fetch: async () => Response.json({ recorded: true }), timeoutMs: 1_000,
  });
  const ok = async () => ({ ok: true as const });
  const client = {
    servesMarker: async () => 'not_served' as const,
    goCheck: async () => ({ ok: true as const, answer: go, target: { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'g' } }),
    registerTokens: ok, revokeTokens: ok, launchFailed: ok, repairMcpShim: ok, setVisible: ok, putHostedTab: ok, hostedTabExit: ok, endSession: ok,
    resumeSignal: async () => ({ launch_seq: 41, turn_seq: 7, state: cell.state ?? 'stopped', harness_session_id: 'conversation', hook_ready: true }),
  };
  const deps: FactoryLauncherDeps = {
    installSendGate: () => {}, client: client as unknown as LaunchClient, projectChecks: async () => [],
    preflight: async () => ({
      checks: [], harnessVersion: '2.1.355',
      launch: { cliPath: '/usr/local/bin/claude', tabEnv: { source: 'login_shell', env: { HOME: '/home/user', PATH: '/usr/bin' } } },
    }),
    currentScope: () => 'account:org', generation: () => 'g', accountHome: () => '/account', sidecarPort: () => 47311,
    branch: { check: async () => ({ ok: false, error: 'unavailable' }), create: async (target) => ({ ok: true, result: { branch: target.name, repositories: [] } }) },
    prepareWorktrees: async () => ({ ok: true, shellFallback: null, answer: { setup: null, worktrees: [
      { worktreeId: 'wt_1', resourceId: 'res_1', path: '/work', commit: 'abc1234', sourceDirty: false, reused: false },
    ] } }),
    releaseWorktrees: async () => ({ skipped: null, removed: [], error: null }), mainCheckoutRoot: async () => null,
    claudeTrust: { gitRoots: async () => ({ kind: 'not_repository' }), realpath: async path => path, record: async () => { throw new Error('no folder trust in this run'); } },
    readPermissionKeys: async ({ workingFolder, mainCheckoutRoot }) => readClaudePermissionKeys({
      ...claudeConfigLocations({}, '/nonexistent-home'), workingFolder, mainCheckoutRoot, managedDir: '/nonexistent-managed', preferencesDir: '/nonexistent-preferences',
    }),
    telemetryChoice: async () => 'cowork', writeFolder: async () => ({ ok: true }), rewriteFolder: async () => ({ ok: true }), removeFolder: async () => {},
    sideload: { codexSkills: async () => true, deliver: async () => 'local_entry', clear: async () => {}, reclaim: async () => {}, end: async () => {}, sweep: async () => {} },
    restoreWorktrees: async () => { throw new Error('every folder is in place'); }, folderExists: async () => true, realpath: async path => path,
    transcriptPermissionMode: async () => ({ kind: 'none' }),
    mintTokens: () => ({ hooks: 'h'.repeat(43), mcp: 'm'.repeat(43), telemetry: 't'.repeat(43) }), newUuid: () => '3b2f6a9e-1c44-4d5e-9e8a-000000000001',
    redirects, readEditorMode: async () => (cell.vim ? 'vim' : 'normal'), forkPtyHost: host, killProcessGroup: () => {}, signalWriter: () => true,
    writerGroupStopped: async () => false, quitting: () => false, emit: () => {}, startTimeoutMs: 1_000, claudeExitWaitMs: 20, now: clock,
  };
  const launcher = createFactoryLauncher(deps);
  const launched = await launcher.launch('ask_1');
  if (!launched.ok) throw new Error(`the launch failed: ${JSON.stringify(launched)}`);
  const typing: { typesFixedLine?(sessionId: string, text: string): void } = launcher;
  if (cell.fixedLine) typing.typesFixedLine?.(SESSION, cell.fixedLine);
  for (const step of cell.steps ?? []) {
    if ('wait' in step) skipped += step.wait;
    else launcher.write(SESSION, step.user, 41);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  let settled = false;
  const { stops } = wireAgentList(launcher, {
    run: async () => ({ ok: false, reason: 'spawn_failed' }) as never, homeDir: '/home/user', typingTurns: createTypingTurns(),
    connect: () => ({ origin: 'http://127.0.0.1:26866', headers: {}, generation: 'g', storeKey: 'store', current: () => true }),
    fetch: async (input, init) => {
      if (String(input).endsWith('/stop-observation')) {
        settled = JSON.parse(String(init?.body)).outcome === 'process_settled';
        return new Response(null, { status: 204 });
      }
      const listed = cell.unlisted ? {} : { stopped_coordinators: [{ session_id: SESSION, attempt_id: 'attempt-1', launch_seq: 41 }] };
      return Response.json({ commands: [], pending: false, ...listed });
    },
  });
  await stops.stopNow(SESSION, false);
  await new Promise(resolve => setTimeout(resolve, 60));
  stops.clear();
  return { cell: name, runs: running, settled };
}

it('ends a stopped coordinator at an empty box, and keeps every other process as the base did', async () => {
  const head: Outcome[] = [];
  for (const [name, cell] of Object.entries({ ...ENDS, ...STAYS })) head.push(await run(name, cell));
  if (process.env.STOPPED_PROCESS_BOTH_WAYS_OUT) {
    writeFileSync(process.env.STOPPED_PROCESS_BOTH_WAYS_OUT, `${JSON.stringify(head, null, 1)}\n`);
    return;
  }
  const base = JSON.parse(readFileSync(join(__dirname, '__fixtures__', `stopped-process-both-ways-${BASE_COMMIT}.json`), 'utf8')) as Outcome[];
  expect(base).toEqual(head.map(({ cell }) => ({ cell, runs: true, settled: false })));
  expect(head.filter(outcome => !outcome.runs).map(outcome => outcome.cell)).toEqual(Object.keys(ENDS));
  /* The row reads Stopped at once for an ended process and for one kept for
     the user's text. Every other listed one is asked about again. */
  expect(head.filter(outcome => outcome.settled).map(outcome => outcome.cell))
    .toEqual([...Object.keys(ENDS), ...Object.keys(STAYS).filter(cell => STAYS[cell].box !== undefined)]);
});
