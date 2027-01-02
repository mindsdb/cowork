/* A stand-in for the desktop bridge's factoryLaunch member, set before
   platform/host reads it, so a hosted agent's page runs as it does in the
   desktop app. The registry contains a running agent whose
   Terminal replays a short Claude Code screen. ?case=exited shows the
   agent after its process exited with code 0, and ?case=exited-alone after
   its process was killed without Cowork asking (code 137), so the tab
   offers Resume. ?case=codex-trust shows a Codex tab's trust step, and
   ?case=plan and ?case=fix-plan run Build and Review in plan mode, on a
   Claude Code whose plan the Inbox answers. ?case=sign-off-waiting and
   ?case=signed-off run Review on the sync job at its Sign-off step, after
   the fixes it pushed (R14-AgentTerm-k3-Waiting and -SignedOff).
   ?case=plan-restart shows Build while Cowork starts it again on the rows
   its plan's approval changed, after its process ended. The
   folder picker answers `window.fixturePick`, so a capture can pick an
   Extra folder, and desktop main's check of the extra folders finds
   ~/team-prompts holding what ~/.claude/skills and ~/.codex/skills link to
   (R12-ExtraFolders-v2-eng5707). ?case=chat gives the Chat's composer an unsent draft and
   one text waiting in the agent's queue. ?case=handoff-picks starts Claude
   Code and the engine, and reads both CLIs installed (handoffPicks). With
   &before the sidecar serves sign-off-next-start, so Build's picks show
   Before Build starts, as D-NextMore-AskFirst draws them: the branch
   fix/flaky-login-test, the user's Claude Code settings read, and the ports
   WEB_PORT 41020 and API_PORT 41021. &before=unknown reads a
   ~/.claude/settings.json that isn't JSON (D-NextMore-SettingsUnknown-eng5324),
   and &before=layers puts the work item in the project auth as a feature,
   in the ENG-5314 boards' scenario, so Build's skill lines follow the start
   line (D-NextMore-Line-eng5314-r2).
   ?case=links ends Build's turn with a PR's URL, a hyperlink Claude Code
   prints for a Markdown link (OSC 8) and a file: link; the bridge's
   openExternal keeps each address it gets in `window.fixtureOpened`. */

import { CLAUDE_CODE_INBOX_ANSWERS_VERSION } from '../../shared/factory-contract';
import type { FactoryChatDraftsBridge } from '../../shared/factory-chat-drafts';
import type { ExtraFolderCheck, ExtraFolderLink, HostedAgentInfo } from '../../shared/factory-launch';
import type { CodexPermissionReading, PermissionReading, PermissionReadRequest } from '../../shared/factory-permission';
import type { FactorySendQueueBridge, SendQueueSnapshot } from '../../shared/factory-send-queue';

const params = new URLSearchParams(window.location.search);
const scene = params.get('case');
export const missingTerminal = scene === 'ended' || scene === 'stopped' || scene === 'elsewhere' || scene === 'starting' ? scene : null;
const exitedAlone = params.get('case') === 'exited-alone';
const exited = params.get('case') === 'exited' || exitedAlone;
const exitCode = exitedAlone ? 137 : 0;
const codexTrust = params.get('case') === 'codex-trust';
/* ?case=handoff-picks runs in a shell that starts Claude Code and the
   engine, so the hand-off's picks panel lists all five harness rows. */
export const handoffPicks = params.get('case') === 'handoff-picks';
export const handoffBefore = !handoffPicks || !params.has('before') ? null
  : params.get('before') === 'unknown' ? 'unknown' as const : params.get('before') === 'layers' ? 'layers' as const : 'read' as const;
const BEFORE_WORKTREE = { kind: 'ok', value: {
  held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [],
  ports: { WEB_PORT: 41020, API_PORT: 41021 },
} };
/* The menu's Codex row, over settings of the user's own that skip Codex's asks. */
const CODEX_READ: CodexPermissionReading = {
  harness: 'codex_tab', approvalPolicy: 'never', sandboxMode: 'danger-full-access', defaultPermissions: null, unknown: null,
  adminFile: null, managed: null, configFile: '/Users/alex/.codex/config.toml', codexHomeFromEnv: false,
};
/* ?case=plan-restart: Build's approval changed its rows to High with
   Ultracode off, and its process ended for the restart. */
const planRestart = params.get('case') === 'plan-restart';
/* ?case=plan and ?case=fix-plan: Build's and Review's own plan wait above the Terminal. */
export const planAgent = params.get('case') === 'plan' ? 'build' as const : params.get('case') === 'fix-plan' ? 'review' as const : null;
/* A plan's case runs in plan mode on the oldest Claude Code whose asks an
   Inbox answer decides, since the sidecar keeps an older release's asks in
   its Terminal. */
/* ?case=sign-off-waiting and ?case=signed-off: Review on the sync job at its Sign-off step. */
export const signOffCase = params.get('case') === 'sign-off-waiting' ? 'waiting' as const
  : scene === 'stopped' ? 'stopped' as const
  : scene === 'signed-off' || scene === 'ended' || scene === 'elsewhere' ? 'signed' as const : null;
const cliVersion = planAgent ? CLAUDE_CODE_INBOX_ANSWERS_VERSION : signOffCase ? '2.1.337' : '2.1.336';
const chatCase = params.get('case') === 'chat';
const linksCase = params.get('case') === 'links';

const E = '\x1b[';
/* A terminal hyperlink (OSC 8), as Claude Code prints a Markdown link. */
const hyperlink = (url: string, text: string) => `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
const RULE = `${E}2m${'─'.repeat(96)}${E}0m`;
const SCREEN = [
  '',
  ` ${E}38;5;174m▐▛███▜▌${E}0m   ${E}1mClaude Code${E}0m v${cliVersion}`,
  `${E}38;5;174m▝▜█████▛▘${E}0m  Haiku 5.5 with low effort`,
  `  ${E}38;5;174m▘▘ ▝▝${E}0m    ~/.cowork-factory/factory/worktrees/workspaces/7f3c2a1e/invoice-app`,
  '',
  `${E}2m❯${E}0m Start work on the invoice export: find where totals round, and say what "done" means.`,
  '',
  `${E}38;5;250m⏺${E}0m I'll read how an invoice adds up its lines first.`,
  '',
  `${E}32m⏺${E}0m ${E}1mRead${E}0m(src/billing/invoice.ts)`,
  `  ⎿  Read 182 lines`,
  '',
  `${E}38;5;250m⏺${E}0m Totals round once per line in ${E}1mlineTotal()${E}0m and again in ${E}1minvoiceTotal()${E}0m, so a`,
  '  ten-line invoice can drift by a cent. Done means one rounding, at the invoice total,',
  '  with a test for the ten-line case.',
  ...(linksCase ? [
    '',
    `${E}38;5;250m⏺${E}0m Opened https://github.com/mindsdb/cowork/pull/2100 for review.`,
    `  The plan is in ${hyperlink('https://github.com/mindsdb/cowork/pull/2100/files', "the PR's files")}, and the notes are in`,
    `  ${hyperlink('file:///etc/passwd', 'the local notes')}.`,
  ] : []),
  '',
  RULE,
  `${E}2m❯${E}0m `,
  RULE,
  `  ${E}36m⏸ ${planAgent ? 'plan' : 'manual'} mode on${E}0m ${E}2m(shift+tab to cycle)${E}0m`,
  '',
].join('\r\n');
/* Review's last turn on the sync job: its checks, its fixes and its sign-off. */
const DOT = `${E}36m●${E}0m`;
const REVIEW_SCREEN = [
  `${DOT} Read PR #812 and src/sync/job.ts`,
  `${DOT} Bash(pnpm test --filter sync)`,
  `  ${E}32m14 passed${E}0m`,
  '',
  `${DOT} The retry works. Two things were missing, and I pushed a fix for each`,
  '  to feat/add-retry-sync-job.',
  '',
  '  - Fixes: the backoff now stops at 4 s, and a 400 is no longer retried.',
  '  - Tests: pnpm test --filter sync runs 14 tests, and all of them pass.',
  '  - Findings: the page lists 2 raised, 2 confirmed and 0 refuted.',
  '',
  '  I’ve opened your sign-off and am waiting for your decision.',
  '',
  `${E}2mWorked for 23s · done 4:39 PM${E}0m`,
  '',
  RULE,
  `${E}36m❯${E}0m `,
  RULE,
  `  ${E}2mmanual mode on · ? for shortcuts${E}0m`,
  '',
].join('\r\n');
const CODEX_SCREEN = [
  '',
  `${E}33m●${E}0m This folder has hooks from Cowork. Trust them?`,
  `  ${E}2mRun /hooks, then choose Trust all and continue.${E}0m`,
  '',
  '> /hooks',
].join('\r\n');

export const fixtureAgent: HostedAgentInfo = {
  ...(codexTrust && { harness: 'codex_tab' as const, trustStep: true }),
  sessionId: '7f3c2a1e-5b8d-4c1f-9e2a-3d4b5c6d7e8f',
  name: planAgent ? planAgent + '-c4e8a2f6' : signOffCase ? 'review-c4e8a2f6' : codexTrust || planRestart ? 'build-c4e8a2f6' : 'start-work-c4e8a2f6',
  flowAgent: planAgent ?? (signOffCase ? 'review' : codexTrust || planRestart ? 'build' : 'start_work'),
  workItemId: 'c4e8a2f6-3b1d-4f7e-a9c5-2d6b8e0f1a3c',
  cliVersion,
  model: signOffCase ? 'claude-opus-5-5' : 'claude-haiku-5-5',
  effort: signOffCase ? 'high' : planRestart ? 'xhigh' : 'low',
  ultracode: planRestart,
  permissionMode: planAgent ? 'plan' : 'default',
  cwd: signOffCase ? '/Users/alex/.cowork-factory/worktrees/add-retry-sync-job'
    : '/Users/someone/.cowork-factory/factory/worktrees/workspaces/7f3c2a1e-5b8d-4c1f-9e2a-3d4b5c6d7e8f/invoice-app',
  commit: '6f700e054ec29209fd1bd33d1d39b8d77c6404f4',
  running: !exited && !planRestart,
  exitCode: exited ? exitCode : planRestart ? 0 : null,
  resumable: exitedAlone,
  ...(planRestart && { planRestart: { effort: 'high' as const, ultracode: false } }),
};

/* The Chat's queue: one text waiting while the agent works. */
const CHAT_QUEUE: SendQueueSnapshot = chatCase ? {
  queues: [{ sessionId: fixtureAgent.sessionId, agentName: fixtureAgent.name, items: [{
    kind: 'text', id: 'rec_0123456789abcdef0123456789abcdef', sessionId: fixtureAgent.sessionId, agentName: fixtureAgent.name,
    box: 'chat_view', text: 'Also check the credit-note export for the same rounding.', reason: 'no_input_state',
    queuedAt: '2026-12-12T14:05:00Z',
  }] }],
  returned: [],
} : { queues: [], returned: [] };

const factorySendQueue: FactorySendQueueBridge = {
  type: async () => ({ kind: 'failed', failure: 'unavailable' }),
  act: async () => ({ kind: 'failed', failure: 'unavailable' }),
  snapshot: async () => CHAT_QUEUE,
  onChanged: () => () => {},
};

/* The Chat's unsent text, as desktop main kept it. */
const factoryChatDrafts: FactoryChatDraftsBridge = {
  read: async sessionId => ({
    kind: 'read', text: chatCase && sessionId === fixtureAgent.sessionId ? 'Then add a test for a credit note with ten lines.' : '',
  }),
  write: async () => true,
};

/* The links whose targets ~/team-prompts holds: two of Claude Code's
   skills and one of Codex's. Every other folder is clear. */
const TEAM_PROMPTS = '/Users/alex/team-prompts';
const TEAM_PROMPTS_LINKS: ExtraFolderLink[] = [
  { harness: 'claude_code', link: '/Users/alex/.claude/skills/close' },
  { harness: 'claude_code', link: '/Users/alex/.claude/skills/review' },
  { harness: 'codex', link: '/Users/alex/.codex/skills/close' },
];
const checkExtraFolders = async (folders: readonly string[]): Promise<ExtraFolderCheck[]> =>
  folders.map((folder) => folder === TEAM_PROMPTS ? { kind: 'links', links: TEAM_PROMPTS_LINKS } : { kind: 'clear' });

const fixtureOpened: string[] = [];
Object.assign(window, { fixtureOpened, antontron: {
  openExternal: async (url: string) => { fixtureOpened.push(url); },
  factorySendQueue,
  factoryChatDrafts,
  homeDir: '/Users/alex',
  pickCodeFolder: async () => ({ ok: true, path: (window as { fixturePick?: string }).fixturePick ?? '/Users/alex/factory-prompts' }),
  factoryLaunch: {
    preflight: async () => [],
    launch: async () => ({ ok: true, agent: fixtureAgent }),
    agents: async () => missingTerminal ? [] : [fixtureAgent],
    ...(missingTerminal && {
      agentStatus: async (sessionId: string) => ({
        hosted: null,
        starting: sessionId === fixtureAgent.sessionId && missingTerminal === 'starting',
        restarted: sessionId === fixtureAgent.sessionId && (missingTerminal === 'ended' || missingTerminal === 'stopped'),
      }),
    }),
    page: async (sessionId: string, after: number) => {
      if (missingTerminal || sessionId !== fixtureAgent.sessionId) return null;
      return {
        items: after < 1 ? [{ seq: 1, data: codexTrust ? CODEX_SCREEN : signOffCase ? REVIEW_SCREEN : SCREEN }] : [],
        firstSeq: 1,
        nextSeq: 1,
        status: exited || planRestart ? 'exited' : 'running',
        exitCode: exited ? exitCode : planRestart ? 0 : null,
      };
    },
    async setVisible() {},
    write() {},
    resize() {},
    onData: () => () => {},
    onExit: () => () => {},
    onOpened: () => () => {},
    resumeAgent: async () => ({ ok: true }),
    startAgain: async () => ({ ok: true }),
    /* The Codex case's Build holds its branch's folder. */
    worktreeAuthority: async () => ({ kind: 'ok', value: {
      authorized: true, held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null,
    } }),
    restoreCard: async () => null,
    async dismissRestoreCard() {},
    onRestoreCard: () => () => {},
    onQuitAsk: () => () => {},
    async answerQuit() {},
    onRelaunched: () => () => {},
    checkExtraFolders,
    ...(handoffPicks && {
      heldSetup: async () => null, readMemory: async () => null, supportsHostedClaude: () => true, supportsEngine: () => true,
    }),
    ...(handoffBefore && {
      readPermission: async ({ harness }: PermissionReadRequest): Promise<PermissionReading> => harness === 'codex_tab' ? CODEX_READ
        : { harness: 'claude_code', autoModeDisabled: false, configDirFromEnv: false,
          unreadable: handoffBefore === 'unknown' ? { scope: 'user', problem: 'not_json' } : null },
      checkBranch: async () => ({ ok: true, check: { name: 'fix/flaky-login-test', own: false, refusal: null, startable: true,
        repositories: [{ resource_id: 'res-northwind/web', repo: 'northwind/web', state: 'free', git: null }] } }),
      previewWorktree: async () => BEFORE_WORKTREE,
    }),
  },
  /* Claude Code and Codex at versions that take every pick. */
  ...(handoffPicks && { factoryHealth: { cliVersions: async () => ({
    claude: { kind: 'version', version: '2.1.337' }, codex: { kind: 'version', version: '0.173.0' } }) } }),
} });
