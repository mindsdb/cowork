/* The skills both of desktop main's skill writers take in their tests: the
   session folder's plugin (src/main/factory/session-files.ts) and the
   worktree copy (src/main/factory/worktree-sideload.ts). */
import {
  PLUGIN_SKILL_FILES_MAX, type PluginSkill, type PluginSkillFile, type PluginSkillFileRefusal,
} from '../../src/shared/factory-contract';

/* A thin skill of the user's: its SKILL.md, a reference beside it, and the
   built-in it replaces. `references` holds two files, so a later file finds
   the folder an earlier one made. */
export const LAYERED_SKILL: PluginSkill = {
  name: 'kickoff-ticket',
  markdown: 'Follow `replaced/built-in.md`, with these changes: at `code`, run `make lint` before each commit.\n',
  files: [
    { path: 'references/lint.md', text: '# Lint\nRun make lint.\n' },
    { path: 'references/checks/style.md', text: '# Style\n' },
    { path: 'replaced/built-in.md', text: '---\nname: kickoff-ticket\n---\n# Kickoff\n' },
  ],
};

/* A script the skill runs by its path, which the sidecar marks executable. */
export const SKILL_SCRIPT: PluginSkillFile = { path: 'scripts/check.sh', text: '#!/bin/sh\necho checked\n', executable: true };

/* A file list a writer must refuse whole, and the refusal its own check names. */
export interface RefusedFileList {
  readonly label: string;
  readonly refusal: PluginSkillFileRefusal;
  readonly files: readonly PluginSkillFile[];
}

/* Each file list a writer must refuse whole. `climbTo` is the `..` path that
   climbs from the skill's folder to where the writer's test looks for an
   escaped file. */
export function refusedFiles(climbTo: string): readonly RefusedFileList[] {
  return [
    { label: 'an absolute path', refusal: 'absolute', files: [{ path: '/tmp/escape.md', text: 'x' }] },
    { label: 'a .. segment', refusal: 'dot_segment', files: [{ path: climbTo, text: 'x' }] },
    { label: 'a . segment', refusal: 'dot_segment', files: [{ path: './lint.md', text: 'x' }] },
    { label: 'an empty segment', refusal: 'empty_segment', files: [{ path: 'references//lint.md', text: 'x' }] },
    { label: 'a backslash', refusal: 'backslash', files: [{ path: 'references\\lint.md', text: 'x' }] },
    { label: 'a NUL', refusal: 'nul', files: [{ path: 'references/lint\0.md', text: 'x' }] },
    { label: 'SKILL.md', refusal: 'skill_md', files: [{ path: 'SKILL.md', text: 'x' }] },
    { label: 'skill.md', refusal: 'skill_md', files: [{ path: 'skill.md', text: 'x' }] },
    {
      label: 'two paths that fold alike', refusal: 'duplicate',
      files: [{ path: 'references/Lint.md', text: 'x' }, { path: 'references/lint.md', text: 'y' }],
    },
    {
      label: 'too many files', refusal: 'too_many_files',
      files: Array.from({ length: PLUGIN_SKILL_FILES_MAX + 1 }, (_, i) => ({ path: `f${i}.md`, text: '' })),
    },
  ];
}

/* The message both writers throw when their own check refuses a skill. */
export function unsafeSkillMessage(refusal: string): string {
  return `A plugin skill is unsafe to write: ${refusal}`;
}
