/* A stand-in for the desktop bridge, set before platform/host reads it, for
   factory-work-items.tsx: its platform is the browser's own, so on a Mac the
   side bar leaves the traffic lights' room as the Mac app does, and the
   signed-in account is Alex Morgan in Northwind, whose initials mark a
   comment. The token is unsigned: only the page decodes it, and no request
   leaves the page.

   A scene whose agent runs in a terminal or as an engine agent (Scene.
   terminal and Scene.coding, ENG-5776's wi- scenes) gets desktop main's
   registry as the agent's own page fixture stubs it (factory-agent-
   bridge.ts): agents() lists the terminal's tab, and the terminal replays
   the scene's screen, drawn again at each resize while the agent runs, as
   Claude Code redraws to the terminal's width. The agent holds its branch's
   folder, the send queue holds the scene's queued text, and the Chat's
   composer keeps no draft. A hand-off scene's picks panel reads Claude Code
   and Codex at versions that take every pick, as the agent page's
   hand-off frame does. */

import './factory-next-agent-bridge';
import type { UserTerminalBridge } from '../../shared/user-terminal';
import type { FactoryChatDraftsBridge } from '../../shared/factory-chat-drafts';
import type { FactoryLaunchBridge, TerminalChunk } from '../../shared/factory-launch';
import type { LaunchCheck } from '../../shared/factory-launch-checks';
import type { FactorySendQueueBridge, SendQueueSnapshot } from '../../shared/factory-send-queue';
import { startLaunch } from './factory-build-start';
import { startBranchCheck } from './factory-start-repositories';
import { isOneOf } from '../../shared/factory-contract';
import { isScene, PLAN_HARNESSES, sceneOf, type SceneTerminal } from './factory-work-item-scenes';

const params = new URLSearchParams(window.location.search);
const sceneName = params.get('scene');
/* `folder=taken`: another agent took the branch's folder, so a writer's page offers Resume. */
const folderTaken = params.get('folder') === 'taken';
const planOn = params.get('plan');
const scene = isScene(sceneName) ? sceneOf(sceneName, isOneOf(PLAN_HARNESSES, planOn) ? { planOn } : {}) : null;
const terminal = scene?.terminal ?? null;
/* The next-agent fixture's checked launcher: hosted Claude Code is on and
   the worktree is free. */
const nextAgentLaunch = window.antontron.factoryLaunch as FactoryLaunchBridge;

/* A repository's name at its longest that a pane still has to hold, 60 characters. */
const LONG_REPOSITORY = 'northwind-customer-billing-reconciliation-and-reporting-jobs';

/* The width the terminal's first page is drawn at, before its first resize. */
const FIRST_COLS = 80;
/* Clears the screen and its scrollback, and puts the cursor home. */
const CLEAR = '\x1b[2J\x1b[3J\x1b[H';

/* The scene's terminal in the registry, if any, with its first page of
   output and a redraw at each resize while it runs, and its branch's folder
   held by its own agent, so the terminal and an engine writer's composer
   take keys. */
function sessionLaunch(shown: SceneTerminal | null): FactoryLaunchBridge {
  const listeners = new Set<(sessionId: string, chunk: TerminalChunk) => void>();
  let seq = 1;
  return {
    ...nextAgentLaunch,
    ...(scene?.startRepositories && {
      checkBranch: async () => ({ ok: true, check: startBranchCheck() }),
      readPermission: async () => ({ harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false }),
    }),
    agents: async () => (shown ? [shown.agent] : []),
    ...(sceneName === 'wi-starting' && {
      agentStatus: async (id: string) => ({
        hosted: null, starting: scene?.snapshot.sessions.some(row => row.session_id === id && row.state === 'starting') ?? false,
        restarted: false,
      }),
    }),
    page: async (sessionId: string, after: number) => (!shown || sessionId !== shown.agent.sessionId ? null : {
      items: after < 1 ? [{ seq: 1, data: shown.screen(FIRST_COLS) }] : [], firstSeq: 1, nextSeq: seq,
      status: shown.agent.running ? 'running' : 'exited', exitCode: shown.agent.exitCode,
    }),
    resize: (sessionId: string, cols: number) => {
      if (!shown?.agent.running || sessionId !== shown.agent.sessionId) return;
      seq += 1;
      const chunk = { seq, data: CLEAR + shown.screen(cols) };
      for (const listener of listeners) listener(sessionId, chunk);
    },
    onData: (callback: (sessionId: string, chunk: TerminalChunk) => void) => {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    worktreeAuthority: async () => ({ kind: 'ok', value: {
      authorized: !folderTaken, held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null,
    } }),
    onRelaunched: () => () => {},
    resumeAgent: async () => ({ ok: true }),
  } as FactoryLaunchBridge;
}

/* The queue's one text for the agent, which waits until it resumes. */
function queueOf({ agent, queued }: SceneTerminal): SendQueueSnapshot {
  if (!queued) return { queues: [], returned: [] };
  return {
    queues: [{ sessionId: agent.sessionId, agentName: agent.name, items: [{
      kind: 'text', id: 'rec_0123456789abcdef0123456789abcdef', sessionId: agent.sessionId, agentName: agent.name,
      box: 'dock', text: queued, reason: 'no_input_state', queuedAt: '2026-12-01T15:53:00Z',
    }] }],
    returned: [],
  };
}

/* What holds the start the sign-off of wi-handoff-warning, or of
   wi-start-build with a ?checks, leads to:
   the project's skills are off on Claude Code (the default), `two` with a
   shell that sets the effort too, `refused` a server in a project file at a
   long path, `wait` Cowork's service, or `clear` nothing. */
function nextStartChecks(): Pick<FactoryLaunchBridge, 'preflight' | 'projectChecks'> {
  const state = new URLSearchParams(window.location.search).get('checks') ?? 'skills';
  const shared: Record<string, readonly LaunchCheck[]> = {
    two: [{ code: 'effort_env_exported', level: 'warning' }],
    wait: [{ code: 'sidecar_waiting', level: 'wait' }],
    refused: [{ code: 'codex_project_config_untrusted', level: 'refusal', detail: { name: 'linear',
      file: '/Users/alex/Projects/' + LONG_REPOSITORY + '/.codex/config.toml' } }],
  };
  return {
    preflight: async harness => state === 'refused' && harness !== 'codex_tab' ? [] : shared[state] ?? [],
    projectChecks: async context => context.harness !== 'codex_tab' && (state === 'skills' || state === 'two')
      ? [{ code: 'factory_plugin_disabled', level: 'warning' }] : [],
  };
}

const factorySendQueue: FactorySendQueueBridge | undefined = terminal ? {
  type: async () => ({ kind: 'failed', failure: 'unavailable' }),
  act: async () => ({ kind: 'failed', failure: 'unavailable' }),
  snapshot: async () => queueOf(terminal),
  onChanged: () => () => {},
} : undefined;

const factoryChatDrafts: FactoryChatDraftsBridge = {
  read: async () => ({ kind: 'read', text: '' }),
  write: async () => true,
};

/* Plan's open Start Build uses the same checked desktop launch as the
   next-agent fixture. Other work-item scenes only need the account. */
const launch = scene?.nextAsk ? { ...sessionLaunch(terminal), ...startLaunch, ...(params.has('checks') && nextStartChecks()) }
  : sceneName === 'wi-handoff-warning' ? { ...sessionLaunch(terminal), ...nextStartChecks() }
  : terminal || scene?.coding || scene?.conversation || sceneName === 'wi-starting' ? sessionLaunch(terminal) : sceneName === 'plan-handoff' ? nextAgentLaunch : undefined;
const platform = /Mac/.test(navigator.userAgent) ? 'darwin' : /Windows/.test(navigator.userAgent) ? 'win32' : 'linux';
const HAND_OFFS: readonly (string | null)[] = ['wi-handoff', 'wi-handoff-warning', 'wi-handoff-long', 'wi-start-build'];
const handOff = HAND_OFFS.includes(sceneName) || scene?.startRepositories === true;

function base64Url(value: object): string {
  return btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

const TOKEN = [
  base64Url({ alg: 'none', typ: 'JWT' }),
  base64Url({
    sub: 'owner', name: 'Alex Morgan', email: 'alex@northwind.example', preferred_username: 'alex',
    activate_organization: { id: 'org-northwind', name: 'Northwind' },
  }),
  '',
].join('.');

Object.assign(window, { antontron: {
  factoryLaunch: launch,
  ...(terminal && { factorySendQueue, factoryChatDrafts }),
  ...(handOff && { factoryHealth: { cliVersions: async () => ({
    claude: { kind: 'version', version: '2.1.337' }, codex: { kind: 'version', version: '0.173.0' } }) } }),
  homeDir: '/Users/alex',
  getPlatform: () => platform,
  getAccessToken: async () => TOKEN,
} });

/* The saved tab order is read through the desktop bridge on the relaunch board. */
if (new URLSearchParams(window.location.search).get('board') === 'R14-Relaunch') {
  Object.assign(window.antontron, {
    factoryWorkspace: {
      read: async () => {
        const { savedBoard } = await import('./factory-workspace-samples');
        return { scope: 'fixture', layout: savedBoard('R14-Relaunch') };
      },
      save: async () => {},
      captureClose: async () => {},
      onCloseTab: () => () => {},
    },
    userTerminal: {
      restoredCount: async () => 2,
      list: async () => ({ home: '/Users/alex', tabs: ['cowork', 'cowork-server'].map(folder => ({
        id: folder, run: 1, folder: '/Users/alex/Projects/' + folder, shell: '/bin/zsh', name: null,
        restored: true, state: { kind: 'running' as const },
      })) }),
      settings: async () => ({ loginShell: '/bin/zsh', shells: ['/bin/zsh'], defaultShell: null, screenReaderMode: false }),
      page: async id => ({ status: 'running', firstSeq: 1, nextSeq: 1, exitCode: null, items: [{ seq: 1, data: '~/Projects/' + id + ' % ' }] }),
      onToggle: () => () => {}, onNewTab: () => () => {}, onChanged: () => () => {}, onData: () => () => {},
      resize() {}, write() {}, setAvailable() {}, focusWindow() {},
    } satisfies Partial<UserTerminalBridge>,
  });
}
