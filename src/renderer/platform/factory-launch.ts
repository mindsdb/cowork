import { branchFailures } from '../../shared/factory-branch';
import type { FactoryLaunchBridge, HeldBranch } from '../../shared/factory-launch';
import type { LaunchCheck } from '../../shared/factory-launch-checks';
import { WORKTREE_UNREACHABLE } from '../../shared/factory-worktree';

/* The check a shell without the launcher answers: an older shell an OTA
   renderer runs on, or the web build, has no `claude` to launch. */
const NO_LAUNCHER_CHECKS: readonly LaunchCheck[] = [{ code: 'cli_missing', level: 'refusal' }];

const NO_FACTORY_LAUNCH: FactoryLaunchBridge = {
  supportsHostedClaude: () => false,
  readMemory: async () => null,
  readPermission: async () => null,
  preflight: async () => NO_LAUNCHER_CHECKS,
  heldSetup: async () => null,
  checkBranch: async () => ({ ok: false, error: 'unavailable' }),
  previewWorktree: async () => WORKTREE_UNREACHABLE,
  worktreeAuthority: async () => WORKTREE_UNREACHABLE,
  reacquireWorktree: async () => WORKTREE_UNREACHABLE,
  launch: async () => ({ ok: false, refusal: { code: 'checks', checks: NO_LAUNCHER_CHECKS } }),
  /* Ends nothing, whatever ask ids the confirm sends: a shell without the
     launcher can't post the end, which only desktop main may. */
  endAgent: async () => ({ ok: false, reason: 'failed' }),
  agents: async () => [],
  stopNow: async () => false,
  stopAllNow: async () => false,
  stop: async () => false,
  stopAll: async () => false,
  page: async () => null,
  write: () => {},
  resize: () => {},
  setVisible: async () => {},
  onData: () => () => {},
  onExit: () => () => {},
  onOpened: () => () => {},
  /* A shell without restore relaunches nothing, shows no restore card or
     extra folder notice, never asks before a quit and pushes no relaunch. */
  previewStoppedAgent: async () => null,
  continueStoppedAgent: async () => ({ ok: false, reason: 'unavailable' }),
  resumeAgent: async () => ({ ok: false, reason: 'unavailable' }),
  restoreCard: async () => null,
  dismissRestoreCard: async () => {},
  onRestoreCard: () => () => {},
  extraFoldersUnavailable: async () => [],
  dismissExtraFolderUnavailable: async () => {},
  retryExtraFolders: async () => {},
  onExtraFolderUnavailable: () => () => {},
  onQuitAsk: () => () => {},
  onQuitAskClosed: () => () => {},
  quitAskShown: async () => {},
  answerQuit: async () => {},
  onRelaunched: () => () => {},
  /* No agent runs from a shell without the launcher, so nothing here
     refuses a Library folder: the sidecar's own check still runs at the
     Save. */
  checkLibraryFolder: async () => null,
  /* Nor an extra folder: the row adds each pick as the sidecar's Save
     decides, with no warning. */
  checkExtraFolders: async () => null,
  /* readClaudeTrust stays absent here, so an older bridge this stub fills in
     doesn't gain it: its presence says the shell records the Project's
     Claude Code trust answers at a launch (recordsClaudeTrust), and a shell
     without it never asks the trust question. */
};

/* The launcher as host.ts exposes it, from the preload's `factoryLaunch`
   member when this shell has one. */
export function factoryLaunchHost(bridge: FactoryLaunchBridge | undefined): FactoryLaunchBridge {
  if (!bridge) return NO_FACTORY_LAUNCH;
  const supportsStart = typeof bridge.heldSetup === 'function' && typeof bridge.readMemory === 'function'
    && typeof bridge.supportsHostedClaude === 'function';
  /* A shell from before the branch check answers it as unavailable. */
  const checksBranch = typeof bridge.checkBranch === 'function';
  /* A shell from before the permission line answers its read with null. */
  const readsPermission = typeof bridge.readPermission === 'function';
  if (supportsStart && checksBranch && readsPermission && typeof bridge.previewWorktree === 'function' && typeof bridge.worktreeAuthority === 'function'
    && typeof bridge.reacquireWorktree === 'function' && typeof bridge.stopNow === 'function' && typeof bridge.stopAllNow === 'function'
    && typeof bridge.stop === 'function' && typeof bridge.stopAll === 'function') return bridge;
  return {
    ...NO_FACTORY_LAUNCH, ...bridge,
    supportsHostedClaude: supportsStart ? bridge.supportsHostedClaude : NO_FACTORY_LAUNCH.supportsHostedClaude,
    checkBranch: checksBranch ? bridge.checkBranch : NO_FACTORY_LAUNCH.checkBranch,
    supportsEngine: supportsStart ? bridge.supportsEngine : undefined,
  };
}

type HeldAnswer = Awaited<ReturnType<FactoryLaunchBridge['heldSetup']>>;

/* Git's failure as this page reads it, a list of the repositories it failed in. */
function listsFailures(held: HeldBranch): HeldBranch {
  if (held.refusal.error !== 'git_failed') return held;
  const failures = branchFailures({ ...held.refusal });
  return { ...held, refusal: failures ? { error: 'git_failed', failures } : { error: 'unavailable' } };
}

/* The launcher with every Git failure listed. An update can replace the page
   and leave desktop main running, and a main from before the list names one
   repository, both in a launch's answer and in a refusal it still holds. */
export function launchesWithFailuresListed(launcher: FactoryLaunchBridge): FactoryLaunchBridge {
  return {
    ...launcher,
    launch: async (askId, setupAction, options) => {
      const result = await launcher.launch(askId, setupAction, options);
      return result.ok || result.refusal.code !== 'branch_refused' ? result : { ok: false, refusal: listsFailures(result.refusal) };
    },
    heldSetup: async (askId): Promise<HeldAnswer> => {
      const held = await launcher.heldSetup(askId);
      return held?.code === 'branch_refused' ? listsFailures(held) : held;
    },
  };
}

/* The launcher with every launch naming the app's language, which desktop
   main's go check tells the sidecar in UI_LOCALE_HEADER, as authFetch does
   for the window's own requests. `uiLocale` reads the language at the click,
   and null names none. */
export function launchesInLanguage(launcher: FactoryLaunchBridge, uiLocale: () => string | null): FactoryLaunchBridge {
  return {
    ...launcher,
    launch: (askId, setupAction, options) => {
      const locale = uiLocale();
      return launcher.launch(askId, setupAction, locale === null ? options : { ...options, uiLocale: locale });
    },
  };
}
