/* A stand-in for the desktop bridge's factoryLaunch member, set before
   platform/host reads it, so the next-agent card's Start box runs as it does
   in the desktop app: hosted Claude Code is on, the checks pass and the
   worktree is free. Nothing here launches a process. */

import type { BranchTarget } from '../../shared/factory-branch';
import { LOGIN_TEST_BRANCH, SYNC_JOB_BRANCH, SYNC_JOB_ID } from './factory-sample-ids';

const FREE_WORKTREE = { kind: 'ok', value: {
  held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
} };

Object.assign(window, { antontron: {
  factoryLaunch: {
    supportsHostedClaude: () => true,
    supportsEngine: () => true,
    readMemory: async () => null,
    preflight: async () => [],
    heldSetup: async () => null,
    /* The branch the check proposes for the sample's work item. */
    checkBranch: async ({ workItemId }: BranchTarget) => ({ ok: true, check: {
      name: workItemId === SYNC_JOB_ID ? SYNC_JOB_BRANCH : LOGIN_TEST_BRANCH, own: false, refusal: null, startable: true,
      repositories: [{ resource_id: 'res-northwind/web', repo: 'northwind/web', state: 'free', git: null }] } }),
    previewWorktree: async () => FREE_WORKTREE,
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
