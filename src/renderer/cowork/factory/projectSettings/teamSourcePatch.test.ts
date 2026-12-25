import { describe, expect, it } from 'vitest';

import { filesOfPatch } from './teamSourcePatch';

const KICKOFF = [
  'diff --git a/kickoff-ticket/SKILL.md b/kickoff-ticket/SKILL.md',
  'index 3f2a91c..8c04d7e 100644',
  '--- a/kickoff-ticket/SKILL.md',
  '+++ b/kickoff-ticket/SKILL.md',
  '@@ -14,4 +14,5 @@ ## Before you open a PR',
  ' 1. Rebase on the base branch and resolve any conflicts.',
  '-2. Run the unit tests for the files you changed.',
  '-3. Open the PR as a draft.',
  '+2. Run the auth tests with `make test-auth` and fix every failure.',
  '+3. Run the unit tests for the files you changed.',
  '+4. Open the PR as a draft, with the test summary in its body.',
  ' Never push to the base branch.',
];

describe('filesOfPatch', () => {
  it('cuts a patch into its files, each with its path, its counts and its hunks alone', () => {
    const patch = [
      ...KICKOFF,
      'diff --git a/release-notes/SKILL.md b/release-notes/SKILL.md',
      'new file mode 100644',
      'index 0000000..1a2b3c4',
      '--- /dev/null',
      '+++ b/release-notes/SKILL.md',
      '@@ -0,0 +1,2 @@',
      '+# Release notes',
      '+--- a rule, not a file line',
      'diff --git a/old/SKILL.md b/old/SKILL.md',
      'deleted file mode 100644',
      '--- a/old/SKILL.md',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-# Old',
      'diff --git a/logo.png b/logo.png',
      'Binary files a/logo.png and b/logo.png differ',
      '',
    ].join('\n');

    expect(filesOfPatch(patch)).toEqual([
      { path: 'kickoff-ticket/SKILL.md', additions: 3, deletions: 2, hunks: KICKOFF.slice(4).join('\n') },
      { path: 'release-notes/SKILL.md', additions: 2, deletions: 0, hunks: '@@ -0,0 +1,2 @@\n+# Release notes\n+--- a rule, not a file line' },
      { path: 'old/SKILL.md', additions: 0, deletions: 1, hunks: '@@ -1 +0,0 @@\n-# Old' },
      { path: 'logo.png', additions: 0, deletions: 0, hunks: '' },
    ]);
  });

  /* As git 2.x writes them: a name with a non-ASCII letter or a quote in
     double quotes with C escapes, and a name with a space with a tab after
     its `---` or `+++` side. */
  it('names a file whose name git quotes, or ends with a tab, by its name', () => {
    const patch = [
      'diff --git "a/b\\303\\257n.png" "b/b\\303\\257n.png"',
      'Binary files /dev/null and "b/b\\303\\257n.png" differ',
      'diff --git "a/caf\\303\\251/SKILL.md" "b/caf\\303\\251/SKILL.md"',
      '--- /dev/null',
      '+++ "b/caf\\303\\251/SKILL.md"',
      '@@ -0,0 +1 @@',
      '+a',
      'diff --git a/my file.md b/my file.md',
      '--- a/my file.md\t',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-a',
      'diff --git "a/say \\"hi\\".md" "b/say \\"hi\\".md"',
      '--- /dev/null',
      '+++ "b/say \\"hi\\".md"\t',
      '@@ -0,0 +1 @@',
      '+a',
    ].join('\n');

    expect(filesOfPatch(patch).map((file) => file.path)).toEqual(['bïn.png', 'café/SKILL.md', 'my file.md', 'say "hi".md']);
  });

  it('changes no file for an empty patch', () => {
    expect(filesOfPatch('')).toEqual([]);
    expect(filesOfPatch('\n')).toEqual([]);
  });
});
