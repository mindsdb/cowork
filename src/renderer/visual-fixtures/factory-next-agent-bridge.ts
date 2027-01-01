/* A stand-in for the desktop bridge's factoryLaunch member, set before
   platform/host reads it, so the next-agent card's Start box runs as it does
   in the desktop app: hosted Claude Code is on, the checks pass and the
   worktree is free. With ?layers (D-NextMore-Line-eng5314's state) the
   branch is feat/add-retry-sync-job, the worktree holds the ports WEB_PORT
   41020 and API_PORT 41021, and the user's Claude Code settings read, so
   the card's permission line names the mode the work item's Mode starts the
   agent in. A card on the user's own Codex reads a config.toml that sets
   never and full access, which the launch outranks, so its line names the
   Mode's start alone; with ?managed an administrator's file sets never,
   which outranks the launch. With ?case=queue, Build still works in the
   folder of the first row, whose Start would queue. Nothing here launches a
   process. */

import type { BranchTarget } from '../../shared/factory-branch';
import type { ClaudePermissionReading, CodexPermissionReading, PermissionReadRequest } from '../../shared/factory-permission';
import type { WorktreeOpening } from '../../shared/factory-worktree';
import { LOGIN_TEST_BRANCH, SYNC_JOB_BRANCH, SYNC_JOB_ID } from './factory-sample-ids';

const params = new URLSearchParams(window.location.search);
const layers = params.has('layers');
const FREE_WORKTREE = { kind: 'ok', value: {
  held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [],
  ports: layers ? { WEB_PORT: 41020, API_PORT: 41021 } : {},
} };
const BUSY_WORKTREE = { ...FREE_WORKTREE, value: { ...FREE_WORKTREE.value, held_by: 'build-12', holder_session_id: 'build-3f9a1c2e', holder_busy: true } };
const SETTINGS_READ: ClaudePermissionReading = {
  harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false,
};
const MANAGED_FILE = '/etc/codex/managed_config.toml';
const CODEX_READ: CodexPermissionReading = {
  harness: 'codex_tab', approvalPolicy: 'never', sandboxMode: 'danger-full-access', defaultPermissions: null, unknown: null,
  configFile: '/Users/alex/.codex/config.toml', codexHomeFromEnv: false,
  ...(params.has('managed') ? { adminFile: { layer: 'managed', path: MANAGED_FILE }, managed: { path: MANAGED_FILE, keys: ['approval_policy'] } }
    : { adminFile: null, managed: null }),
};
/* The branch the check proposes: D-NextMore-Line-eng5314's with ?layers. */
const syncJobBranch = layers ? 'feat/add-retry-sync-job' : SYNC_JOB_BRANCH;

Object.assign(window, { antontron: {
  factoryLaunch: {
    supportsHostedClaude: () => true,
    supportsEngine: () => true,
    readMemory: async () => null,
    preflight: async () => [],
    heldSetup: async () => null,
    readPermission: async ({ harness }: PermissionReadRequest) => {
      if (harness === 'codex_tab') return CODEX_READ;
      return layers ? SETTINGS_READ : null;
    },
    /* The branch the check proposes for the sample's work item. */
    checkBranch: async ({ workItemId }: BranchTarget) => ({ ok: true, check: {
      name: workItemId === SYNC_JOB_ID ? syncJobBranch : LOGIN_TEST_BRANCH, own: false, refusal: null, startable: true,
      repositories: [{ resource_id: 'res-northwind/web', repo: 'northwind/web', state: 'free', git: null }] } }),
    previewWorktree: async ({ ask_id }: WorktreeOpening) => ask_id === 'queue-offer' ? BUSY_WORKTREE : FREE_WORKTREE,
    cancelQueuedStart: async () => ({ ok: true }),
    worktreeAuthority: async () => FREE_WORKTREE,
    reacquireWorktree: async () => FREE_WORKTREE,
    launch: async () => ({ ok: false, refusal: { code: 'checks', checks: [] } }),
    endAgent: async () => ({ ok: false, reason: 'failed' }),
    agents: async () => [],
    stopNow: async () => false,
    stopAllNow: async () => false,
    stop: async () => false,
    stopAll: async () => false,
    page: async () => null,
    async setVisible() {},
    write() {},
    resize() {},
    onData: () => () => {},
    onExit: () => () => {},
    onOpened: () => () => {},
  },
} });
