/*
 * The cells of oneClickStartBothWays.test.tsx: what a person meets between
 * their click on "Start build" and the agent's start, or while Auto starts
 * the agent for them. A cell names the work item, what the computer, Git and
 * the sidecar answer (World), and the steps the person takes (Step).
 *
 * `must` comes from the approved behavior, never from what a build does:
 *
 * - `free`: the agent starts with no further word from the person. What was
 *   shown before the click is accepted by it, and nothing new came up.
 * - `hold`: no agent starts. `sends` is how many Starts may go out, which is
 *   none unless the cell is about one that fails. `says` is what the window
 *   has to say about it, with no further click.
 *
 * `changed` names, in WHY, the reason a cell reads otherwise at the head than
 * at the base, with the kind of change that the two columns must show. The
 * test fails on a changed cell with none, on a reason of another kind, and on
 * a reason whose cell no longer changes.
 */
import type { FlowAgent, FactoryStartPick, WorkKind } from '../../../../shared/factory-contract';
import type { LaunchRefusal } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';

/* A repository of the Project. One with no folder needs a clone, and one with
   no remote can hold no branch. */
export interface ProjectRepository {
  readonly name: string;
  readonly folder: boolean;
  readonly remote: boolean;
}

export interface SkillAnswer {
  readonly warnings: readonly { readonly code: string; readonly name: string; readonly parent: string | null }[];
  readonly revision: string | null;
  readonly refusal: { readonly code: 'skill_missing' | 'skill_cycle'; readonly name: string; readonly chain: readonly string[] } | null;
}

/* What the computer, Git and the sidecar answer. */
export interface World {
  /* Desktop main's checks, of the computer and of the Project, and how long they take in ms. */
  readonly checks: readonly LaunchCheck[];
  readonly projectChecks: readonly LaunchCheck[];
  readonly checksTake: number;
  readonly checksFail: boolean;
  /* The skill preview, or null from a sidecar that serves none. */
  readonly skills: SkillAnswer | null;
  readonly skillsTake: number;
  /* The Project's repositories, or null while it doesn't read. */
  readonly project: readonly ProjectRepository[] | null;
  /* Git's words for each repository whose remote doesn't answer. */
  readonly dead: Readonly<Record<string, string>>;
  /* Who holds the branch's folder. */
  readonly folder: 'free' | 'idle agent' | 'busy agent' | 'unreadable';
  readonly settings: 'read' | 'unreadable';
  /* How long the launch takes in ms, and what else ends it. */
  readonly launchTakes: number;
  readonly launchEnds: LaunchRefusal | 'offline' | null;
  /* Whether the sidecar takes the sign-off, and a save of the work item's repositories. */
  readonly signOff: 'taken' | 'refused';
  readonly saves: 'taken' | 'refused';
}

export type Step =
  /* The sign-off's own button, "Start build". */
  | { readonly do: 'sign off' }
  | { readonly do: 'sign off twice' }
  /* The sidecar opens the next agent's ask with no click in this window, as at a hand-off in Auto. */
  | { readonly do: 'ask opens' }
  /* Send back with a note, which opens the agent's redo. */
  | { readonly do: 'send back' }
  /* The pick in the sign-off's picks pill. */
  | { readonly do: 'pick'; readonly pick: FactoryStartPick }
  /* The ask's Start, or Retry, on its row. */
  | { readonly do: 'start' }
  | { readonly do: 'not now' }
  | { readonly do: 'remove'; readonly repository: string }
  | { readonly do: 'wait'; readonly ms: number }
  /* Something changes outside the window, and the person comes back to it. */
  | { readonly do: 'world'; readonly now: Partial<World> }
  | { readonly do: 'come back' }
  /* The window loads again, while desktop main runs on. */
  | { readonly do: 'reload' }
  /* The coordinator, not the person, changes the work item's repositories. */
  | { readonly do: 'coordinator takes off'; readonly repository: string }
  /* The agent that was signed off goes on, as after the person wrote to it. */
  | { readonly do: 'first agent works' };

export interface Item {
  readonly kind: WorkKind;
  /* The agent signed off or sent back, and the one that starts. */
  readonly from: FlowAgent;
  readonly next: FlowAgent;
  /* The repositories the work item names, of the Project's. */
  readonly repositories: readonly string[];
  /* They have their branch already. */
  readonly branched: boolean;
  readonly mode: 'manual' | 'auto';
  readonly pick: FactoryStartPick;
}

export interface Cell {
  readonly id: string;
  readonly must: 'hold' | 'free';
  readonly sends?: number;
  readonly says?: RegExp;
  readonly item: Item;
  readonly world: Partial<World>;
  /* What led here, and then what the cell measures. */
  readonly before: readonly Step[];
  readonly act: readonly Step[];
  /* What is put right before the person tries again by hand. */
  readonly fix?: Partial<World>;
  /* The pick the agent has to start on, where it isn't the one the ask proposes. */
  readonly on?: FactoryStartPick;
  readonly changed?: Why;
}

/* How a cell changed. `newly_free` and `new_catch`: only the head does what the
   cell must. `says_why`: both hold it, in other words. `more_clicks`: both
   hold it, and the head takes more clicks by hand. A `new_hold` costs a start
   that the base made, and a lost catch is no kind here, since it always
   fails. */
export type Change = 'newly_free' | 'new_catch' | 'says_why' | 'more_clicks' | 'new_hold';
export type Why = keyof typeof WHY;

/* Why a cell reads otherwise at the head. */
export const WHY = {
  accepts: { change: 'newly_free', why: 'The click accepts the warnings its card showed. The base showed the same ones and then held the start on them.' },
  takesOff: { change: 'newly_free', why: 'The person took the failed repository off, which the base has no control for, so its start fails again.' },
  readsEnd: { change: 'newly_free', why: 'A read that hangs ends after a minute, and Auto tries again. The base waits on that read for good.' },
  ownPick: { change: 'newly_free', why: 'Auto tries the ask’s own pick again after a sign-off’s start was held. The base kept Auto off it, as off a pick the person chose.' },
  oneStart: { change: 'newly_free', why: 'A window that loads again asks desktop main first. The base’s sends a second Start while the first one runs.' },
  asksFirst: { change: 'new_catch', why: 'The work item names none of several repositories, so the card asks which. The base makes the branch in every one of them.' },
  waitsAfterGit: { change: 'new_catch', why: 'After Git failed, Auto waits for the person. The base starts the agent by itself, which costs the head a click where the cause is gone.' },
  keepsPick: { change: 'new_catch', why: 'The start on the person’s own pick was held. The base’s Auto then starts the agent on the pick the person changed.' },
  saysWhy: { change: 'says_why', why: 'The window says what held or ended the start. The base only asks whether to start the agent.' },
  namesGit: { change: 'says_why', why: 'The window names each repository with Git’s words, and offers to take one off where another is left. The base says nothing.' },
  removes: { change: 'says_why', why: 'The person took the failed repository off, and the window waits for their Retry. The base has no control for it.' },
  saysRunning: { change: 'says_why', why: 'The window says that the start runs. The base asks whether to start the agent, or says that it couldn’t.' },
  inDetails: { change: 'more_clicks', why: 'The row names what the checks or the skills found and leaves the Start to Details, beside them. One click on the base’s row starts the agent, and '
    + 'the row never names a warning it starts past.' },
} as const satisfies Record<string, { readonly change: Change; readonly why: string }>;

const NONE: SkillAnswer = { warnings: [], revision: null, refusal: null };
const repository = (name: string, fields: Partial<ProjectRepository> = {}): ProjectRepository => ({ name, folder: true, remote: true, ...fields });
const THREE = ['server', 'app', 'docs'] as const;
export const WORLD: World = {
  checks: [], projectChecks: [], checksTake: 0, checksFail: false, skills: NONE, skillsTake: 0, project: THREE.map(name => repository(name)), dead: {}, folder: 'free',
  settings: 'read', launchTakes: 200, launchEnds: null, signOff: 'taken', saves: 'taken',
};

const OPUS: FactoryStartPick = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false };
/* Auto starts agents on MindsHub alone. */
const MINDSHUB: FactoryStartPick = { ...OPUS, launch_mode: 'mindshub' };
const CODEX: FactoryStartPick = { harness: 'codex_tab', launch_mode: null, model: 'gpt-5.5-codex', effort: 'high', ultracode: false };
const ENGINE: FactoryStartPick = { ...CODEX, harness: 'codex_engine' };
const LOW: FactoryStartPick = { ...OPUS, effort: 'low' };
const LOW_MINDSHUB: FactoryStartPick = { ...MINDSHUB, effort: 'low' };

const BUILD: Item = { kind: 'small_fix', from: 'start_work', next: 'build', repositories: THREE, branched: false, mode: 'manual', pick: OPUS };
const ON_CODEX: Partial<Item> = { pick: CODEX };
const AUTO: Partial<Item> = { mode: 'auto', pick: MINDSHUB };
const ANSWER: Partial<Item> = { kind: 'general', next: 'answer' };
const REVIEW: Partial<Item> = { from: 'build', next: 'review', branched: true };
/* A Send back runs the same agent again. */
const REDO: Partial<Item> = { from: 'build', next: 'build', branched: true };
const FIX_MY_PR: Partial<Item> = { kind: 'pr_fix', from: 'review', next: 'review', repositories: ['server'] };

const SIGN_OFF: Step = { do: 'sign off' };
const OPENS: Step = { do: 'ask opens' };
const RELOAD: Step = { do: 'reload' };
const wait = (ms: number): Step => ({ do: 'wait', ms });
/* Past every try Auto makes again by itself. */
const AUTO_WAITS = wait(200_000);
const world = (now: Partial<World>): Step => ({ do: 'world', now });
const remove = (name: string): Step => ({ do: 'remove', repository: name });

type Rest = Partial<Omit<Cell, 'id' | 'must' | 'item'>> & { readonly item?: Partial<Item> };
const cell = (must: Cell['must'], id: string, { item, ...rest }: Rest = {}): Cell => ({
  id, must, world: {}, before: [], act: [SIGN_OFF], ...rest, item: { ...BUILD, ...item },
});
const free = (id: string, rest?: Rest) => cell('free', id, rest);
const holds = (id: string, says: RegExp | undefined, rest?: Rest) => cell('hold', id, { ...(says && { says }), ...rest });
/* The same in Auto, where the ask opens by itself and Auto has all its tries. */
const autoFree = (id: string, rest?: Rest) => free('Auto: ' + id, { act: [OPENS, AUTO_WAITS], ...rest, item: { ...AUTO, ...rest?.item } });
const autoHolds = (id: string, says: RegExp | undefined, rest?: Rest) => holds('Auto: ' + id, says, { act: [OPENS, AUTO_WAITS], ...rest, item: { ...AUTO, ...rest?.item } });

const check = (code: 'effort_env_exported' | 'factory_plugin_disabled' | 'sideload_no_worktree' | 'codex_folder_trust_unknown') => ({ code, level: 'warning' }) as LaunchCheck;
const refusal = (code: 'cli_missing' | 'codex_missing' | 'codex_folder_untrusted' | 'codex_skills_no_repository') => ({ code, level: 'refusal' }) as LaunchCheck;
const UNREAD: LaunchCheck = { code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } };
const SHELL: LaunchCheck = { code: 'shell_read_failed', level: 'warning', detail: { reason: 'timed_out', shell: '/bin/zsh', shellFile: '~/.zshrc', exit: null, stderr: null } };
const SHIM: LaunchCheck = { code: 'shim_missing', level: 'warning', detail: { helpers: ['cowork-mail'] } };
const below = (version: string): LaunchCheck => ({ code: 'claude_below_2_1_337', level: 'warning', detail: { version } });
const BELOW_310: LaunchCheck = { code: 'claude_below_2_1_310', level: 'warning', detail: { version: '2.1.300' } };
const CODEX_OLD: LaunchCheck = { code: 'codex_below_minimum', level: 'warning', detail: { version: '0.170.0' } };
const STARTING_UP: LaunchCheck = { code: 'sidecar_waiting', level: 'wait' };

const REVISION = 'a'.repeat(64);
const skill = (code: string, revision: string | null = REVISION): SkillAnswer => ({ ...NONE, warnings: [{ code, name: 'build', parent: null }], revision });
const MISSING: SkillAnswer = { ...NONE, refusal: { code: 'skill_missing', name: 'findings-format', chain: ['build', 'findings-format'] } };

const GONE = 'ERROR: Repository not found.';
const SILENT = 'The remote did not answer in time';
const DEAD_DOCS: Partial<World> = { dead: { docs: GONE } };
const DEAD_TWO: Partial<World> = { dead: { server: SILENT, docs: GONE } };
const BACK: Partial<World> = { dead: {} };
const only = (...names: string[]) => names.map(name => repository(name));

const WARNINGS: readonly Cell[] = [
  free('no warning'),
  free('a warning shown: Claude Code’s version didn’t read', { changed: 'accepts', world: { checks: [UNREAD] } }),
  holds('a warning after the click: Claude Code’s version didn’t read', /version/, { changed: 'inDetails', before: [world({ checks: [UNREAD] })] }),
  free('a warning shown: Claude Code is below 2.1.337', { changed: 'accepts', world: { checks: [below('2.1.300')] } }),
  holds('a warning whose version changed after the person read it', /needs an update/, { changed: 'inDetails', world: { checks: [below('2.1.300')] },
    before: [world({ checks: [below('2.1.320')] })] }),
  free('a warning shown: Claude Code is below 2.1.310', { changed: 'accepts', world: { checks: [BELOW_310] } }),
  free('a warning shown: the shell sets the effort', { changed: 'accepts', world: { checks: [check('effort_env_exported')] } }),
  free('a warning shown: a helper is missing', { changed: 'accepts', world: { checks: [SHIM] } }),
  free('a warning shown: the shell setup didn’t read', { changed: 'accepts', world: { checks: [SHELL] } }),
  holds('a warning after the click: the shell setup didn’t read', /plain environment/, { changed: 'inDetails', before: [world({ checks: [SHELL] })] }),
  free('a warning shown: the Project’s skills are off', { changed: 'accepts', world: { projectChecks: [check('factory_plugin_disabled')] } }),
  holds('a warning after the click: the Project’s skills are off', /skills are off/, { changed: 'inDetails',
    before: [world({ projectChecks: [check('factory_plugin_disabled')] })] }),
  holds('a second warning after the click', /skills are off/, { changed: 'inDetails', world: { checks: [UNREAD] },
    before: [world({ projectChecks: [check('factory_plugin_disabled')] })] }),
  free('a warning shown that cleared by the click', { world: { checks: [UNREAD] }, before: [world({ checks: [] })] }),
  free('a warning shown: Codex is below its minimum', { changed: 'accepts', item: ON_CODEX, world: { checks: [CODEX_OLD] } }),
  free('a warning shown: Codex asks to trust the folder', { changed: 'accepts', item: ON_CODEX, world: { checks: [check('codex_folder_trust_unknown')] } }),
  free('Codex · MindsHub, whose start reads none of Claude Code’s checks', { item: { pick: ENGINE }, world: { checks: [UNREAD] } }),
];

const SKILLS: readonly Cell[] = [
  ...(['skill_depth', 'skill_entry_budget', 'skill_catalog_budget', 'skill_step_invalid', 'skill_stop_reserved'] as const)
    .map(code => free('a skill warning shown: ' + code, { changed: 'accepts', world: { skills: skill(code) } })),
  free('a skill note after the click, which holds nothing', { before: [world({ skills: skill('skill_disabled', null) })] }),
  holds('a skill warning after the click', /skill/i, { changed: 'saysWhy', before: [world({ skills: skill('skill_depth') })] }),
  free('a skill warning shown that this build doesn’t know', { changed: 'accepts', world: { skills: skill('skill_of_tomorrow') } }),
  free('the same skill warning shown, at a new revision', { changed: 'accepts', world: { skills: skill('skill_depth') },
    before: [world({ skills: skill('skill_depth', 'b'.repeat(64)) })] }),
  free('a launch warning and a skill warning shown', { changed: 'accepts', world: { checks: [UNREAD], skills: skill('skill_depth') } }),
];

const REFUSALS: readonly Cell[] = [
  holds('a refusal shown: Claude Code isn’t installed', /installed/, { changed: 'inDetails', world: { checks: [refusal('cli_missing')] }, fix: { checks: [] } }),
  free('a refusal shown that the person fixed by the click', { world: { checks: [refusal('cli_missing')] }, before: [world({ checks: [] })] }),
  holds('a refusal after the click: Claude Code isn’t installed', /installed/, { changed: 'inDetails', before: [world({ checks: [refusal('cli_missing')] })],
    fix: { checks: [] } }),
  holds('a refusal shown: Codex doesn’t trust the repository', /trust/, { changed: 'inDetails', item: ON_CODEX,
    world: { checks: [refusal('codex_folder_untrusted')] }, fix: { checks: [] } }),
  holds('a refusal shown: a required skill is missing', /skill/i, { changed: 'inDetails', world: { skills: MISSING }, fix: { skills: NONE } }),
  holds('a wait shown: Cowork’s service still starts', /service/, { changed: 'inDetails', world: { checks: [STARTING_UP] }, fix: { checks: [] } }),
];

/* The page opens a second before the click, so a check that takes longer is still out then. */
const SLOW: readonly Cell[] = [
  free('checks still out at the click, which come back clear', { world: { checksTake: 8_000 }, act: [SIGN_OFF, wait(10_000)] }),
  holds('checks still out at the click, which come back with a warning', /version/, { changed: 'inDetails', world: { checksTake: 8_000, checks: [UNREAD] },
    act: [SIGN_OFF, wait(10_000)] }),
  holds('checks that never answer', /couldn’t read/, { changed: 'saysWhy', world: { checksTake: Infinity }, act: [SIGN_OFF, wait(90_000)], fix: { checksTake: 0 } }),
  holds('checks that fail', /couldn’t read/, { changed: 'saysWhy', world: { checksFail: true }, fix: { checksFail: false } }),
];

const FOLDERS: readonly Cell[] = [
  holds('a busy agent holds the folder', /working in this branch/, { changed: 'saysWhy', world: { folder: 'busy agent' }, fix: { folder: 'free' } }),
  free('an idle agent holds the folder', { world: { folder: 'idle agent' } }),
  holds('an agent turns busy in the folder as the start runs', /working in this branch/, { changed: 'saysWhy', sends: 1, world: { launchTakes: 3_000 },
    act: [SIGN_OFF, wait(1_000), world({ folder: 'busy agent' }), wait(5_000)], fix: { folder: 'free' } }),
  holds('the folder’s holder doesn’t read', /couldn’t read/, { changed: 'saysWhy', world: { folder: 'unreadable' }, fix: { folder: 'free' } }),
  holds('Claude Code’s settings no longer read after the click', /settings/, { changed: 'saysWhy', before: [world({ settings: 'unreadable' })],
    fix: { settings: 'read' } }),
];

const REPOSITORIES: readonly Cell[] = [
  holds('a repository that needs a clone', /[Cc]lone/, { changed: 'saysWhy', world: { project: [...only('server', 'app'), repository('docs', { folder: false })] },
    fix: { project: WORLD.project } }),
  free('a repository of the Project that needs a clone, which the work item doesn’t name', { item: { repositories: ['server', 'app'] },
    world: { project: [...only('server', 'app'), repository('docs', { folder: false })] } }),
  holds('the Project doesn’t read', /project/i, { changed: 'saysWhy', world: { project: null }, fix: { project: WORLD.project } }),
  holds('no repository named, of several', /Which repositories/, { changed: 'asksFirst', item: { repositories: [] } }),
  free('no repository named, of one', { item: { repositories: [] }, world: { project: only('server') } }),
  holds('no repository named, of none', /repository/, { changed: 'saysWhy', sends: 1, item: { repositories: [] }, world: { project: [] } }),
  free('no repository named, of several, for a General item’s Answer', { item: { ...ANSWER, repositories: [] } }),
  free('skills that can’t load, shown, for a General item’s Answer', { changed: 'accepts', item: ANSWER,
    world: { projectChecks: [check('sideload_no_worktree')] } }),
  free('several repositories, for Review', { item: REVIEW }),
  free('a dead remote, for Review', { item: REVIEW, world: DEAD_DOCS }),
];

const PICKS: readonly Cell[] = [
  free('the person’s own pick', { before: [{ do: 'pick', pick: LOW }], on: LOW }),
  free('the person’s own pick on Codex, with its warning shown', { changed: 'accepts',
    before: [{ do: 'pick', pick: CODEX }, world({ checks: [CODEX_OLD] }), { do: 'come back' }, wait(1_000)], on: CODEX }),
  holds('the person’s own pick, held by a warning after the click', /version/, { changed: 'inDetails',
    before: [{ do: 'pick', pick: LOW }, world({ checks: [UNREAD] })], on: LOW }),
  holds('the person’s own pick, after a dead remote', /docs/, { changed: 'namesGit', sends: 1, before: [{ do: 'pick', pick: LOW }], world: DEAD_DOCS, fix: BACK,
    on: LOW }),
];

const GIT: readonly Cell[] = [
  holds('one dead remote', /docs.*Repository not found/, { changed: 'namesGit', sends: 1, world: DEAD_DOCS, fix: BACK }),
  holds('two dead remotes', /server.*did not answer in time.*docs.*Repository not found/, { changed: 'namesGit', sends: 1, world: DEAD_TWO, fix: BACK }),
  holds('a dead remote in the only repository', /server/, { changed: 'namesGit', sends: 1, item: { repositories: ['server'] }, world: { dead: { server: SILENT } },
    fix: BACK }),
  holds('Remove after one dead remote', /repositories changed/, { changed: 'removes', world: DEAD_DOCS, before: [SIGN_OFF], act: [remove('docs')] }),
  free('Retry after Remove', { changed: 'takesOff', world: DEAD_DOCS, before: [SIGN_OFF, remove('docs'), wait(1_000)], act: [{ do: 'start' }] }),
  holds('Remove of one after two dead remotes', /docs/, { changed: 'namesGit', world: DEAD_TWO, before: [SIGN_OFF], act: [remove('server')], fix: BACK }),
  holds('Remove that the sidecar refuses', /repositor/, { changed: 'namesGit', world: { ...DEAD_DOCS, saves: 'refused' }, before: [SIGN_OFF], act: [remove('docs')],
    fix: BACK }),
  holds('Retry on a remote that is still dead', /docs/, { changed: 'namesGit', sends: 1, world: DEAD_DOCS, before: [SIGN_OFF], act: [{ do: 'start' }], fix: BACK }),
  free('Retry on a remote that answers again', { world: DEAD_DOCS, before: [SIGN_OFF, world(BACK)], act: [{ do: 'start' }] }),
  holds('Not now after one dead remote', undefined, { world: DEAD_DOCS, before: [SIGN_OFF], act: [{ do: 'not now' }, wait(5_000)] }),
  holds('a dead remote, once the first agent works again', /docs/, { changed: 'namesGit', world: DEAD_DOCS, before: [SIGN_OFF], act: [{ do: 'first agent works' }],
    fix: BACK }),
  holds('a dead remote, after a reload', /docs/, { changed: 'namesGit', world: DEAD_DOCS, before: [SIGN_OFF], act: [RELOAD], fix: BACK }),
];

const LAUNCHES: readonly Cell[] = [
  holds('a warning that comes up as the start runs', /version/, { changed: 'saysWhy', sends: 1, world: { launchTakes: 3_000 },
    act: [SIGN_OFF, wait(1_000), world({ checks: [UNREAD] }), wait(5_000)] }),
  holds('a launch that fails after its go', /couldn't prepare its worktree/, { changed: 'saysWhy', sends: 1,
    world: { launchEnds: { code: 'launch_failed', reason: 'worktree_failed' } }, fix: { launchEnds: null } }),
  holds('Cowork’s service gives the go no answer', /service didn't answer/, { changed: 'saysWhy', sends: 1, world: { launchEnds: { code: 'go_unanswered' } },
    fix: { launchEnds: null } }),
  holds('a start that never reaches Cowork’s service', /again/, { changed: 'saysWhy', sends: 3, world: { launchEnds: 'offline' }, act: [SIGN_OFF, wait(10_000)],
    fix: { launchEnds: null } }),
  free('a start that reaches Cowork’s service at the second try', { sends: 2, world: { launchEnds: 'offline' },
    act: [SIGN_OFF, wait(1_000), world({ launchEnds: null }), wait(10_000)] }),
  holds('a sign-off that the sidecar doesn’t take', /could not send/, { world: { signOff: 'refused' }, fix: { signOff: 'taken' } }),
  free('two clicks on Start build', { act: [{ do: 'sign off twice' }] }),
  holds('a click on the row while the start runs', /Checking 3 repositories/, { changed: 'saysRunning', world: { launchTakes: 30_000 },
    before: [SIGN_OFF, wait(2_000)], act: [{ do: 'start' }] }),
  free('Not now while the start runs', { sends: 0, world: { launchTakes: 30_000 }, before: [SIGN_OFF, wait(2_000)], act: [{ do: 'not now' }, wait(35_000)] }),
  free('a reload while the start runs', { sends: 0, world: { launchTakes: 30_000 }, before: [SIGN_OFF, wait(2_000)], act: [RELOAD, wait(35_000)] }),
  /* The window that loaded again learns of the start from desktop main, which takes no second one. */
  holds('a click after a reload, while the start still runs', /Checking 3 repositories/, { changed: 'saysRunning', sends: 1, world: { launchTakes: 60_000 },
    before: [SIGN_OFF, wait(2_000), RELOAD], act: [{ do: 'start' }] }),
];

const REDOS: readonly Cell[] = [
  free('a Send back’s redo', { item: REDO, act: [{ do: 'send back' }] }),
  holds('a Send back’s redo, with a warning', /version/, { changed: 'saysWhy', item: REDO, before: [world({ checks: [UNREAD] })],
    act: [{ do: 'send back' }, AUTO_WAITS] }),
  free('a Send back’s redo, whose folder a busy agent frees', { item: REDO, world: { folder: 'busy agent' },
    act: [{ do: 'send back' }, wait(10_000), world({ folder: 'free' }), wait(60_000)] }),
  holds('a Send back’s redo, with a dead remote', /docs/, { changed: 'namesGit', sends: 1, item: { ...REDO, branched: false }, world: DEAD_DOCS,
    act: [{ do: 'send back' }, AUTO_WAITS], fix: BACK }),
  holds('Fix my PR’s redo, with a dead remote', /server/, { changed: 'namesGit', sends: 1, item: FIX_MY_PR, world: { dead: { server: SILENT } },
    act: [{ do: 'send back' }, AUTO_WAITS], fix: BACK }),
  free('Fix my PR’s redo', { item: FIX_MY_PR, act: [{ do: 'send back' }] }),
];

const AUTOS: readonly Cell[] = [
  autoFree('no warning'),
  autoHolds('a warning', /version/, { changed: 'inDetails', world: { checks: [UNREAD] }, fix: { checks: [] } }),
  autoFree('a warning that clears in its first minute', { act: [OPENS, wait(8_000), world({ checks: [] }), wait(60_000)], world: { checks: [UNREAD] } }),
  autoFree('a warning that the person saw as they signed off', { changed: 'accepts', act: [SIGN_OFF, AUTO_WAITS], world: { checks: [UNREAD] } }),
  autoHolds('a skill warning', /skill/i, { changed: 'inDetails', world: { skills: skill('skill_depth') }, fix: { skills: NONE } }),
  autoHolds('a refusal', /installed/, { changed: 'inDetails', world: { checks: [refusal('cli_missing')] }, fix: { checks: [] } }),
  autoHolds('a wait that goes on', /service/, { changed: 'inDetails', world: { checks: [STARTING_UP] }, fix: { checks: [] } }),
  autoFree('a wait that ends in its first minute', { act: [OPENS, wait(8_000), world({ checks: [] }), wait(60_000)], world: { checks: [STARTING_UP] } }),
  autoHolds('checks that never answer', /couldn’t read/, { changed: 'saysWhy', world: { checksTake: Infinity }, act: [OPENS, wait(400_000)],
    fix: { checksTake: 0 } }),
  autoFree('checks that answer again after they hung', { changed: 'readsEnd', world: { checksTake: Infinity },
    act: [OPENS, wait(30_000), world({ checksTake: 0 }), AUTO_WAITS] }),
  autoHolds('a busy agent holds the folder', /working in this branch/, { changed: 'saysWhy', world: { folder: 'busy agent' } }),
  autoFree('a busy agent frees the folder after four minutes', { world: { folder: 'busy agent' },
    act: [OPENS, wait(240_000), world({ folder: 'free' }), wait(60_000)] }),
  autoHolds('a repository that needs a clone', /[Cc]lone/, { changed: 'saysWhy',
    world: { project: [...only('server', 'app'), repository('docs', { folder: false })] }, fix: { project: WORLD.project } }),
  autoHolds('the Project doesn’t read', /project/i, { changed: 'saysWhy', world: { project: null }, fix: { project: WORLD.project } }),
  autoFree('the Project reads at its second try', { world: { project: null }, act: [OPENS, wait(2_000), world({ project: WORLD.project }), wait(30_000)] }),
  autoHolds('Claude Code’s settings don’t read', /settings/, { changed: 'saysWhy', world: { settings: 'unreadable' }, fix: { settings: 'read' } }),
  autoHolds('no repository named, of several', /Which repositories/, { changed: 'asksFirst', act: [SIGN_OFF, AUTO_WAITS], item: { repositories: [] } }),
  autoHolds('no repository named, of several, with no click', /repositor/, { changed: 'asksFirst', item: { repositories: [] } }),
  autoHolds('no repository named, of none', /repository/, { changed: 'saysWhy', sends: 1, item: { repositories: [] }, world: { project: [] } }),
  autoFree('no repository named, of one', { item: { repositories: [] }, world: { project: only('server') } }),
  autoHolds('one dead remote', /docs/, { changed: 'namesGit', sends: 1, world: DEAD_DOCS, fix: BACK }),
  autoHolds('one dead remote, which answers again', /docs/, { changed: 'namesGit', world: DEAD_DOCS, before: [OPENS], act: [world(BACK), AUTO_WAITS] }),
  autoHolds('Remove after one dead remote', /repositories changed/, { changed: 'removes', world: DEAD_DOCS, before: [OPENS], act: [remove('docs'), AUTO_WAITS] }),
  autoHolds('the coordinator takes the dead one off', /repositories changed/, { changed: 'waitsAfterGit', world: DEAD_DOCS, before: [OPENS],
    act: [{ do: 'coordinator takes off', repository: 'docs' }, AUTO_WAITS] }),
  autoFree('the coordinator takes one off before the start', { world: { folder: 'busy agent' }, before: [OPENS],
    act: [{ do: 'coordinator takes off', repository: 'docs' }, world({ folder: 'free' }), wait(60_000)] }),
  autoHolds('a dead remote, after a reload', /docs/, { changed: 'waitsAfterGit', world: DEAD_DOCS, before: [OPENS], act: [RELOAD, AUTO_WAITS], fix: BACK }),
  autoHolds('a dead remote that answers again, after a reload', /docs/, { changed: 'waitsAfterGit', world: DEAD_DOCS, before: [OPENS, world(BACK)],
    act: [RELOAD, AUTO_WAITS] }),
  autoFree('a reload before the ask opened', { before: [RELOAD] }),
  autoFree('a reload while the start runs', { changed: 'oneStart', sends: 0, world: { launchTakes: 30_000 }, before: [OPENS, wait(2_000)],
    act: [RELOAD, wait(60_000)] }),
  autoHolds('a launch that fails after its go', /couldn't prepare its worktree/, { changed: 'saysWhy', sends: 1,
    world: { launchEnds: { code: 'launch_failed', reason: 'worktree_failed' } }, fix: { launchEnds: null } }),
  autoFree('the person’s own pick', { before: [{ do: 'pick', pick: LOW_MINDSHUB }], act: [SIGN_OFF, AUTO_WAITS], on: LOW_MINDSHUB }),
  autoHolds('the person’s own pick, held by a warning that cleared', /version/, { changed: 'inDetails',
    before: [{ do: 'pick', pick: LOW_MINDSHUB }, world({ checks: [UNREAD] }), SIGN_OFF],
    act: [world({ checks: [] }), AUTO_WAITS], on: LOW_MINDSHUB }),
  autoHolds('the person’s own pick, held, and then other repositories', /repositories changed/, { changed: 'keepsPick',
    before: [{ do: 'pick', pick: LOW_MINDSHUB }, world({ checks: [UNREAD] }), SIGN_OFF],
    act: [world({ checks: [] }), { do: 'coordinator takes off', repository: 'docs' }, AUTO_WAITS], on: LOW_MINDSHUB }),
  autoFree('the ask’s own pick, held by a warning that clears', { changed: 'ownPick', before: [world({ checks: [UNREAD] }), SIGN_OFF],
    act: [world({ checks: [] }), AUTO_WAITS] }),
  autoHolds('Not now after one dead remote', undefined, { world: DEAD_DOCS, before: [OPENS], act: [{ do: 'not now' }, AUTO_WAITS] }),
];

export const CELLS: readonly Cell[] = [
  ...WARNINGS, ...SKILLS, ...REFUSALS, ...SLOW, ...FOLDERS, ...REPOSITORIES, ...PICKS, ...GIT, ...LAUNCHES, ...REDOS, ...AUTOS,
];
