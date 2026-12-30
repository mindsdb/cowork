import type { StartHarness } from '../../../../shared/factory-contract';

/** In menu order. A path identifies the launcher as well as its sign-in. */
const paths = ['claudeOwn', 'claudeMindsHub', 'codexMindsHub', 'codexOwn', 'anton'] as const;
export type HarnessPath = typeof paths[number];

export interface HarnessAvailability<Path extends HarnessPath = HarnessPath> {
  paths: readonly Path[];
  terminalTabs: boolean;
}

const START_PATHS = ['claudeOwn', 'claudeMindsHub', 'codexMindsHub', 'codexOwn', 'anton'] as const;
export type StartPath = typeof START_PATHS[number];

/** The harness each Start path runs on, with both Claude paths on Claude Code. */
const PATH_HARNESS = {
  claudeOwn: 'claude_code', claudeMindsHub: 'claude_code', codexMindsHub: 'codex_engine', codexOwn: 'codex_tab', anton: 'anton',
} as const satisfies Record<StartPath, StartHarness>;

/** The harness a Start path runs on. */
export function pathHarness(path: StartPath): StartHarness {
  return PATH_HARNESS[path];
}

/** The menu's path for a pick's harness: a pick that names no harness runs
 * on Claude Code. */
export function startPath(harness: StartHarness = 'claude_code', mode?: 'own_login' | 'mindshub' | null): StartPath {
  if (harness === 'claude_code' && mode === 'mindshub') return 'claudeMindsHub';
  return START_PATHS.find(path => PATH_HARNESS[path] === harness) ?? 'claudeOwn';
}

/** The `harnessMenu` entry that names a harness: its path's own entry, or the
 * plain `claude` for Claude Code where no path is known, as on an agent's
 * row from a sidecar that sends none and on a count of both Claude paths. */
export type HarnessNameEntry = StartPath | 'claude';

export function harnessNameEntry(harness: StartHarness, mode: 'own_login' | 'mindshub' | null | undefined): HarnessNameEntry {
  if (harness === 'claude_code' && mode == null) return 'claude';
  return startPath(harness, mode);
}

/** The launch paths that Start and its Settings editors can offer in this
 * shell. Both terminal paths need terminal tabs, which harnessOptions checks;
 * `codexTab` is false where the sidecar runs the start on Claude Code alone,
 * such as a coordinator's proposal. */
export function startHarnessAvailability(terminalTabs: boolean, engine: boolean, codexTab = true): HarnessAvailability<StartPath> {
  const paths: StartPath[] = ['claudeOwn', 'claudeMindsHub'];
  if (engine) paths.push('codexMindsHub', 'anton');
  if (codexTab) paths.push('codexOwn');
  return { paths, terminalTabs };
}

const families = {
  claudeOwn: 'claude', claudeMindsHub: 'claude', codexMindsHub: 'codex', codexOwn: 'codex', anton: 'anton',
} as const;

/** The `harnessMenu` entry that names a harness without its path: "Claude",
 * "Codex" or "Anton". */
export function harnessFamilyEntry(harness: StartHarness): typeof families[StartPath] {
  return families[startPath(harness)];
}

/** A shared source of labels for the composer and other controls that edit a pick. */
export function harnessOptions<Path extends HarnessPath>({ paths: built, terminalTabs }: HarnessAvailability<Path>) {
  const visible = paths.filter((path): path is Path => {
    if (!built.some(available => available === path)) return false;
    return terminalTabs || path === 'codexMindsHub' || path === 'anton';
  });
  return visible.map(path => {
    const family = families[path];
    const dual = built.some(other => other !== path && families[other] === family);
    return {
      path,
      /** A row drops the suffix when the build has one path in its family. Where terminal tabs don't run, a row keeps
       * it, since the refusal of a terminal pick names the row in full. A closed pick always names the path. */
      label: 'harnessMenu.' + (dual ? path : family),
      triggerLabel: 'harnessMenu.' + path,
      payer: 'harnessMenu.' + path + 'Payer',
      help: 'harnessMenu.' + path + 'Help',
    };
  });
}
