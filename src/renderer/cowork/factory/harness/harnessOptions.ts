import type { StartHarness } from '../../../../shared/factory-contract';

/** In menu order. A path identifies the launcher as well as its sign-in. */
const paths = ['claudeOwn', 'claudeMindsHub', 'codexMindsHub', 'codexOwn', 'anton'] as const;
export type HarnessPath = typeof paths[number];

export interface HarnessAvailability<Path extends HarnessPath = HarnessPath> {
  paths: readonly Path[];
  terminalTabs: boolean;
  claudeGrant?: 'enabled' | 'wrong_org' | 'hidden';
}

const START_PATHS = ['claudeOwn', 'codexMindsHub', 'codexOwn', 'anton'] as const;
export type StartPath = typeof START_PATHS[number];

/** The harness each Start path runs on, one path per harness. */
const PATH_HARNESS = {
  claudeOwn: 'claude_code', codexMindsHub: 'codex_engine', codexOwn: 'codex_tab', anton: 'anton',
} as const satisfies Record<StartPath, StartHarness>;

/** The harness a Start path runs on. */
export function pathHarness(path: StartPath): StartHarness {
  return PATH_HARNESS[path];
}

/** The menu's path for a pick's harness: a pick that names no harness runs
 * on Claude Code. */
export function startPath(harness: StartHarness = 'claude_code'): StartPath {
  return START_PATHS.find(path => PATH_HARNESS[path] === harness) ?? 'claudeOwn';
}

/** The launch paths that Start and its Settings editors can offer in this
 * shell. Both terminal paths need terminal tabs, which harnessOptions checks;
 * `codexTab` is false where the sidecar runs the start on Claude Code alone,
 * such as a coordinator's proposal. */
export function startHarnessAvailability(terminalTabs: boolean, engine: boolean, codexTab = true): HarnessAvailability<StartPath> {
  const paths: StartPath[] = ['claudeOwn'];
  if (engine) paths.push('codexMindsHub', 'anton');
  if (codexTab) paths.push('codexOwn');
  return { paths, terminalTabs };
}

const families = {
  claudeOwn: 'claude', claudeMindsHub: 'claude', codexMindsHub: 'codex', codexOwn: 'codex', anton: 'anton',
} as const;

/** A shared source of labels for the composer and other controls that edit a pick. */
export function harnessOptions<Path extends HarnessPath>({ paths: built, terminalTabs, claudeGrant = 'hidden' }: HarnessAvailability<Path>) {
  const visible = paths.filter((path): path is Path => {
    if (!built.some(available => available === path)) return false;
    if (!terminalTabs && path !== 'codexMindsHub' && path !== 'anton') return false;
    return path !== 'claudeMindsHub' || claudeGrant !== 'hidden';
  });
  return visible.map(path => {
    const family = families[path];
    const dual = visible.some(other => other !== path && families[other] === family);
    return {
      path,
      /** A row drops the suffix when its family shows one path; a closed pick always names the path. */
      label: 'harnessMenu.' + (dual ? path : family),
      triggerLabel: 'harnessMenu.' + path,
      payer: 'harnessMenu.' + path + 'Payer',
      help: 'harnessMenu.' + path + 'Help',
      disabled: path === 'claudeMindsHub' && claudeGrant === 'wrong_org',
    };
  });
}
