import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

// The installers comment is where testers get a Preview, and several runs write it:
// a push builds macOS and Linux, and a labeled Windows build can end an hour later.
// These tests run the real step against a stand-in for `gh`, so a run that drops
// another run's row, or links a file this repository did not publish, fails here.

interface WorkflowJob {
  needs?: string | string[];
  if?: string;
  uses?: string;
  with?: Record<string, string>;
  permissions?: Record<string, string>;
  concurrency?: { group: string; 'cancel-in-progress': boolean; queue?: string };
  steps?: { run?: string; env?: Record<string, string> }[];
}

interface PullRequestComment {
  id: number;
  author: string;
  body: string;
}

interface CommentRun {
  labels: string[];
  comments?: PullRequestComment[];
  built?: Record<string, string>;
  /** The part of an API path whose read fails. */
  failingRead?: string;
}

interface CommentRow {
  name: string;
  value: string;
}

interface Workflow {
  on: { workflow_call: { outputs?: Record<string, unknown> } };
  jobs: Record<string, WorkflowJob>;
}

function workflow(file: string): Workflow {
  return yaml.load(readFileSync(new URL(`../../.github/workflows/${file}.yml`, import.meta.url), 'utf8')) as Workflow;
}

const caller = workflow('pr-installers').jobs;
const comment = workflow('pr-installer-comment').jobs.comment;
const isWindows = process.platform === 'win32';

const MAC = 'signed-macos-pkg';
const WINDOWS = 'signed-windows-ev';
const LINUX = 'build-linux-deb';
const MARKER = '<!-- pr-installer-artifacts -->';
const BOT = 'github-actions[bot]';
const COMMENT_ID = 7802972860;
const PREVIEWS = 'https://downloads.mindshub.ai/mindshub-cowork';

const url = {
  mac: (sha: string) => `${PREVIEWS}/mac/previews/mindshub-cowork-2.26.12.29.1-preview-${sha}.pkg`,
  windows: (sha: string) => `${PREVIEWS}/windows/previews/mindshub-cowork-2.26.12.29.1-preview-${sha}.exe`,
  amd64: (sha: string) => `${PREVIEWS}/linux-amd64/previews/mindshub-cowork-2.26.12.29.1-preview-${sha}-amd64.deb`,
  arm64: (sha: string) => `${PREVIEWS}/linux-arm64/previews/mindshub-cowork-2.26.12.29.1-preview-${sha}-arm64.deb`,
};

const from = (name: string, sha: string) => `${name}, from [\`${sha}\`](https://github.com/owner/repo/commit/${sha})`;
const row = {
  mac: (sha: string): CommentRow => ({ name: from('macOS installer (.pkg)', sha), value: url.mac(sha) }),
  windows: (sha: string): CommentRow => ({ name: from('Windows installer (.exe)', sha), value: url.windows(sha) }),
  amd64: (sha: string): CommentRow => ({ name: from('Linux installer (.deb, amd64)', sha), value: url.amd64(sha) }),
  arm64: (sha: string): CommentRow => ({ name: from('Linux installer (.deb, arm64)', sha), value: url.arm64(sha) }),
};
const LAST_RUN: CommentRow = { name: 'Last updated by', value: 'https://github.com/owner/repo/actions/runs/99' };

/** A comment as the shared environment-comment workflow wrote it, with no commit in a row's name. */
function earlierFormat(rows: CommentRow[]): PullRequestComment {
  const table = [...rows, { name: 'Build run', value: 'https://github.com/owner/repo/actions/runs/1' }];
  return {
    id: COMMENT_ID,
    author: BOT,
    body: [
      MARKER, '## Installers built · `preview`', '', '| | |', '| :--- | :--- |',
      ...table.map(({ name, value }) => `| ${name} | ${value} |`), '',
      '<sub>Updated on every push to this PR.</sub>', '',
    ].join('\n'),
  };
}

const EVERY_PLATFORM = earlierFormat([
  { name: 'macOS installer (.pkg)', value: url.mac('5c942a1') },
  { name: 'Windows installer (.exe)', value: url.windows('5c942a1') },
  { name: 'Linux installer (.deb, amd64)', value: url.amd64('5c942a1') },
  { name: 'Linux installer (.deb, arm64)', value: url.arm64('5c942a1') },
]);

const GITHUB_STUB = `gh() {
  if [ -n "$FAILING_READ" ] && [[ "$2" == *"$FAILING_READ"* ]]; then return 1; fi
  case "$*" in
    "api repos/owner/repo/pulls/7") cat "$RUNNER_TEMP/fixture-pull.json" ;;
    "api repos/owner/repo/issues/7/comments?per_page=100 --paginate") cat "$RUNNER_TEMP/fixture-comments.json" ;;
    "api -X "*" -F body=@body.md") echo "$3 $4" >> "$RUNNER_TEMP/writes"; cp body.md "$RUNNER_TEMP/sent.md" ;;
    *) echo "unexpected gh call: $*" >&2; return 1 ;;
  esac
}`;

/** Run the comment step as GitHub does and return what it wrote to the pull request. */
function updateComment({ labels, comments = [], built = {}, failingRead = '' }: CommentRun) {
  const folder = mkdtempSync(join(tmpdir(), 'installer-comment-'));
  try {
    writeFileSync(join(folder, 'fixture-pull.json'), JSON.stringify({ labels: labels.map((name) => ({ name })) }));
    writeFileSync(join(folder, 'fixture-comments.json'), JSON.stringify(
      comments.map(({ id, author, body }) => ({ id, user: { login: author }, body })),
    ));
    const result = spawnSync('bash', ['-ec', GITHUB_STUB + '\n' + comment.steps![0].run], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH, RUNNER_TEMP: folder, PR_NUMBER: '7', BUILT: JSON.stringify(built), FAILING_READ: failingRead,
        GITHUB_REPOSITORY: 'owner/repo', GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '99', GITHUB_HEAD_REF: 'fix/preview',
      },
    });
    const read = (name: string) => (existsSync(join(folder, name)) ? readFileSync(join(folder, name), 'utf8') : '');
    const body = read('sent.md');
    const rows = [...body.matchAll(/^\| (.+) \| (\S+) \|$/gm)]
      .map(([, name, value]) => ({ name, value }))
      .filter(({ name }) => name !== ':---');
    return { status: result.status, writes: read('writes').trim(), body, rows };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const UPDATED = `PATCH repos/owner/repo/issues/comments/${COMMENT_ID}`;
const CREATED = 'POST repos/owner/repo/issues/7/comments';
const NONE_YET = 'Windows installer: none yet.';

describe.skipIf(isWindows)('the installers comment', () => {
  it('keeps the Windows row with its own commit when a push builds macOS and Linux', () => {
    const push = updateComment({
      labels: [MAC, WINDOWS, LINUX],
      comments: [EVERY_PLATFORM],
      built: {
        macos_download_url: url.mac('daa0b60'), windows_download_url: '',
        linux_amd64_download_url: url.amd64('daa0b60'), linux_arm64_download_url: url.arm64('daa0b60'),
      },
    });
    expect(push.writes).toBe(UPDATED);
    expect(push.rows).toEqual([row.mac('daa0b60'), row.windows('5c942a1'), row.amd64('daa0b60'), row.arm64('daa0b60'), LAST_RUN]);
    expect(push.body).not.toContain(NONE_YET);
  });

  it('keeps newer macOS and Linux rows when an older Windows build finishes last', () => {
    const newerPush = updateComment({
      labels: [MAC, WINDOWS, LINUX],
      built: {
        macos_download_url: url.mac('daa0b60'),
        linux_amd64_download_url: url.amd64('daa0b60'), linux_arm64_download_url: url.arm64('daa0b60'),
      },
    });
    expect(newerPush.writes).toBe(CREATED);
    expect(newerPush.body).toContain(NONE_YET);

    const windows = updateComment({
      labels: [MAC, WINDOWS, LINUX],
      comments: [{ id: COMMENT_ID, author: BOT, body: newerPush.body }],
      built: { windows_download_url: url.windows('5c942a1') },
    });
    expect(windows.rows).toEqual([row.mac('daa0b60'), row.windows('5c942a1'), row.amd64('daa0b60'), row.arm64('daa0b60'), LAST_RUN]);
    expect(windows.body).not.toContain(NONE_YET);
  });

  it('lists what a failed build uploaded and keeps the row of the platform that failed', () => {
    const failed = updateComment({
      labels: [MAC, LINUX],
      comments: [EVERY_PLATFORM],
      built: { linux_amd64_download_url: url.amd64('daa0b60'), linux_arm64_download_url: url.arm64('daa0b60') },
    });
    expect(failed.rows).toEqual([row.mac('5c942a1'), row.amd64('daa0b60'), row.arm64('daa0b60'), LAST_RUN]);
  });

  it.each([
    [[WINDOWS, LINUX], [row.windows, row.amd64, row.arm64]],
    [[MAC, LINUX], [row.mac, row.amd64, row.arm64]],
    [[MAC, WINDOWS], [row.mac, row.windows]],
    [[], []],
  ])('keeps only the rows whose label is on the pull request: %j', (labels, kept) => {
    const update = updateComment({ labels, comments: [EVERY_PLATFORM] });
    expect(update.writes).toBe(UPDATED);
    expect(update.rows).toEqual([...kept.map((platform) => platform('5c942a1')), LAST_RUN]);
    expect(update.body).not.toContain(NONE_YET);
  });

  it('drops a build whose label went while it ran', () => {
    const update = updateComment({
      labels: [LINUX], comments: [EVERY_PLATFORM], built: { windows_download_url: url.windows('daa0b60') },
    });
    expect(update.rows).toEqual([row.amd64('5c942a1'), row.arm64('5c942a1'), LAST_RUN]);
  });

  it('says that Windows has no installer yet, in a new comment when there is none', () => {
    const update = updateComment({ labels: [WINDOWS] });
    expect(update.writes).toBe(CREATED);
    expect(update.rows).toEqual([LAST_RUN]);
    expect(update.body).toContain(NONE_YET);
    expect(update.body).toContain(
      '(https://github.com/owner/repo/actions/workflows/dev-build-deploy.yml?query=branch%3Afix%2Fpreview)',
    );
    expect(update.body).toContain('If its `build-windows` jobs are running or wait for their reviewer, an installer is on its way.');
    expect(update.body).toContain('removing the `signed-windows-ev` label and adding it again');
  });

  it('says what a Preview updates and what it does not', () => {
    expect(updateComment({ labels: [LINUX], comments: [EVERY_PLATFORM] }).body).toContain(
      "A Preview updates Cowork's server and Anton each time it starts. It doesn't update the app: install a newer one from here.",
    );
  });

  it.each([
    ['another host', 'https://example.com/mindshub-cowork/windows/previews/mindshub-cowork-2.26.12.29.1-preview-5c942a1.exe'],
    ['a longer host', url.windows('5c942a1').replace('mindshub.ai', 'mindshub.ai.example.com')],
    ["another platform's folder", url.windows('5c942a1').replace('/windows/', '/mac/')],
    ['a folder outside previews', url.windows('5c942a1').replace('/previews/', '/snapshots/')],
    ['a path that climbs', url.windows('5c942a1').replace('/previews/', '/previews/../')],
    ['a valid address after another host', 'https://example.com/' + url.windows('5c942a1')],
    ['a query string', url.windows('5c942a1') + '?x=1'],
    ['no TLS', url.windows('5c942a1').replace('https:', 'http:')],
    ['Markdown after the link', url.windows('5c942a1') + ')[x](https://example.com'],
  ])('drops a Windows row with %s', (_case, value) => {
    const update = updateComment({
      labels: [WINDOWS, LINUX],
      comments: [earlierFormat([
        { name: 'Windows installer (.exe)', value },
        { name: 'Linux installer (.deb, amd64)', value: url.amd64('5c942a1') },
      ])],
    });
    expect(update.rows).toEqual([row.amd64('5c942a1'), LAST_RUN]);
    expect(update.body).toContain(NONE_YET);
    expect(update.body).not.toContain('example.com');
  });

  it("reads and edits only the workflow's own comment", () => {
    const stranger = { ...EVERY_PLATFORM, id: 1, author: 'someone' };
    const alone = updateComment({ labels: [WINDOWS], comments: [stranger] });
    expect(alone.writes).toBe(CREATED);
    expect(alone.rows).toEqual([LAST_RUN]);

    const both = updateComment({ labels: [WINDOWS], comments: [stranger, EVERY_PLATFORM] });
    expect(both.writes).toBe(UPDATED);
    expect(both.rows).toEqual([row.windows('5c942a1'), LAST_RUN]);
  });

  it("leaves the workflow's other comments on the pull request alone", () => {
    const environment = { id: 2, author: BOT, body: '<!-- pr-env-access -->\n## No PR environment for this pull request' };
    expect(updateComment({ labels: [WINDOWS], comments: [environment] }).writes).toBe(CREATED);
    expect(updateComment({ labels: [WINDOWS], comments: [environment, EVERY_PLATFORM] }).writes).toBe(UPDATED);
  });

  it('keeps the rows of a comment someone edited in the browser, which saves CRLF line ends', () => {
    const edited = { ...EVERY_PLATFORM, body: EVERY_PLATFORM.body.replaceAll('\n', '\r\n') };
    expect(updateComment({ labels: [MAC, WINDOWS], comments: [edited] }).rows)
      .toEqual([row.mac('5c942a1'), row.windows('5c942a1'), LAST_RUN]);
  });

  it('writes nothing on a pull request with no installer label and no comment', () => {
    expect(updateComment({ labels: ['deploy'] })).toMatchObject({ status: 0, writes: '' });
  });

  it.each<[string, Partial<CommentRun>]>([
    ['the labels cannot be read', { failingRead: '/pulls/' }],
    ['the comment cannot be read', { failingRead: '/comments' }],
    ['the build names a file outside previews', { built: { windows_download_url: `${PREVIEWS}/windows/mindshub-cowork-latest.exe` } }],
  ])('fails and leaves the comment alone when %s', (_case, run) => {
    const update = updateComment({ labels: [WINDOWS], comments: [EVERY_PLATFORM], ...run });
    expect(update.status).not.toBe(0);
    expect(update.writes).toBe('');
  });
});

describe('the installers comment jobs', () => {
  it('reads and writes the comment in one job that takes turns per pull request', () => {
    expect(Object.keys(workflow('pr-installer-comment').jobs)).toEqual(['comment']);
    expect(comment.concurrency).toEqual({
      group: 'pr-installer-comment-${{ github.event.pull_request.number }}', 'cancel-in-progress': false, queue: 'max',
    });
    expect(comment.permissions).toEqual({ 'pull-requests': 'write' });
    const writers = Object.entries(caller).filter(([, job]) => job.permissions?.['pull-requests'] === 'write');
    expect(writers.map(([name, job]) => [name, job.uses])).toEqual([
      ['comment-labels', './.github/workflows/pr-installer-comment.yml'],
      ['comment-builds', './.github/workflows/pr-installer-comment.yml'],
    ]);
  });

  // A renamed output would read as a platform with no build, and its row would never come.
  it('reads every installer that a build reports, by its name', () => {
    const step = comment.steps![0];
    expect(step.env).toEqual({
      GH_TOKEN: '${{ github.token }}', PR_NUMBER: '${{ github.event.pull_request.number }}', BUILT: '${{ inputs.built }}',
    });
    const read = [...step.run!.matchAll(/output: "(\w+)"/g)].map(([, name]) => name);
    expect(read.sort()).toEqual(Object.keys(workflow('build-installers').on.workflow_call.outputs!).sort());
  });

  // The first call can't wait for the build: a Windows build stays open until its
  // reviewer approves it. The second must not require success, or a failed platform
  // hides the others.
  it('writes before the build, and after a build that finished in any way', () => {
    expect(caller['comment-labels']).toMatchObject({ needs: 'gate', if: "needs.gate.outputs.eligible == 'true'" });
    expect(caller['comment-labels'].with).toBeUndefined();
    expect(caller['comment-builds']).toMatchObject({
      needs: ['gate', 'build-installers'],
      if: "${{ !cancelled() && needs.gate.outputs.eligible == 'true' && needs.build-installers.result != 'skipped' }}",
      with: { built: '${{ toJSON(needs.build-installers.outputs) }}' },
    });
  });
});
