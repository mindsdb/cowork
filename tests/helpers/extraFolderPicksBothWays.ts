/* A Project's extra folder picks, both ways: twelve folders in a home laid
   out as a user's whose skills live in a prompts folder, each picked once in
   the Extra folders row, whose outcome the run records as added, warned or
   refused. ~/.claude/skills and ~/.codex/skills link into the prompts folder
   one skill at a time, ~/.claude/settings.json links into a dotfiles folder,
   ~/.agents/skills is itself a link, ~/.claude/commands holds a link whose
   target doesn't exist yet, and ~/.claude/projects holds a link no harness
   loads from. The run's own home is written as <home>.

   This module imports nothing from src, so
   src/renderer/cowork/factory/projectSettings/extraFolderPicks.bothWays.test.tsx
   runs it at the head, and the same two files ran once in an export of
   60a87475a (git archive, with both copied in) to capture the base column in
   src/renderer/cowork/factory/projectSettings/__fixtures__/extra-folder-picks-60a87475a.json. */
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/* What a case must do at the head: warn before adding, add as before, or be
   refused as the sidecar's Save refuses an agent config folder. */
export type PickExpectation = 'must_warn' | 'must_stay_free' | 'must_refuse';

/* What a pick did in the row: joined the list, showed the link warning, or
   showed a refusal line. */
export type PickOutcome = 'added' | 'warned' | 'refused' | 'nothing';

export interface PickCase {
  readonly name: string;
  readonly folder: string;
  readonly expect: PickExpectation;
}

export interface PickRecord {
  readonly name: string;
  readonly outcome: PickOutcome;
}

/* The twelve folders, relative to the home, with what each must do. */
export const PICK_CASES: readonly PickCase[] = [
  { name: 'prompts_repository', folder: 'tidbits', expect: 'must_warn' },
  { name: 'prompts_skills_folder', folder: 'tidbits/prompts/skills', expect: 'must_warn' },
  { name: 'one_linked_skill', folder: 'tidbits/prompts/skills/close', expect: 'must_warn' },
  { name: 'dotfiles_with_linked_settings', folder: 'dotfiles', expect: 'must_warn' },
  { name: 'agents_skills_target', folder: 'shared-skills', expect: 'must_warn' },
  { name: 'dangling_link_target', folder: 'drafts', expect: 'must_warn' },
  { name: 'notes_beside', folder: 'notes', expect: 'must_stay_free' },
  { name: 'name_starts_the_same', folder: 'tidbits-old', expect: 'must_stay_free' },
  { name: 'dotfiles_sibling', folder: 'dotfiles/vim', expect: 'must_stay_free' },
  { name: 'unloaded_link_target', folder: 'scratch', expect: 'must_stay_free' },
  { name: 'project_checkout', folder: 'Projects/app', expect: 'must_stay_free' },
  { name: 'claude_config_folder', folder: '.claude', expect: 'must_refuse' },
];

async function link(target: string, at: string): Promise<void> {
  await mkdir(dirname(at), { recursive: true });
  await symlink(target, at);
}

/* Builds the home under the system's temporary folder and answers its real
   path. The caller removes it. */
export async function makePickHome(): Promise<string> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'extra-folder-picks-')));
  for (const folder of [
    'tidbits/prompts/skills/close', 'tidbits/prompts/skills/review', 'tidbits-old', 'dotfiles/vim', 'notes', 'scratch',
    'shared-skills/plan', 'drafts', 'Projects/app', '.claude/agents', '.claude/projects', '.codex/rules',
  ]) await mkdir(join(home, folder), { recursive: true });
  await writeFile(join(home, 'dotfiles', 'claude-settings.json'), '{}');
  await link(join(home, 'tidbits/prompts/skills/close'), join(home, '.claude/skills/close'));
  await link('../../tidbits/prompts/skills/review', join(home, '.claude/skills/review'));
  await link(join(home, 'dotfiles/claude-settings.json'), join(home, '.claude/settings.json'));
  await link(join(home, 'drafts/draft.md'), join(home, '.claude/commands/draft.md'));
  await link(join(home, 'scratch'), join(home, '.claude/projects/scratch-repo'));
  await link(join(home, 'tidbits/prompts/skills/close'), join(home, '.codex/skills/close'));
  await link(join(home, 'shared-skills'), join(home, '.agents/skills'));
  return home;
}
