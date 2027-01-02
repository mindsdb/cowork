import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { FIXTURE_GROUPS, REST_GROUP, suitesInGroup } from '../../e2e/helpers/fixture-configs';

interface WorkflowStep {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  'continue-on-error'?: boolean;
  'timeout-minutes'?: number;
}

interface WorkflowJob {
  'runs-on'?: string;
  'timeout-minutes'?: number;
  if?: string;
  name?: string;
  needs?: string | string[];
  uses?: string;
  env?: Record<string, string>;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  steps?: WorkflowStep[];
  concurrency?: { group: string; 'cancel-in-progress': boolean | string; queue?: string };
  strategy?: { matrix: Record<string, (string | number)[]> };
}

interface Workflow {
  'run-name'?: string;
  on: { workflow_call?: { outputs?: Record<string, { value: string }> } };
  jobs: Record<string, WorkflowJob>;
}

function workflow(file: string) {
  return yaml.load(readFileSync(new URL(`../../.github/workflows/${file}.yml`, import.meta.url), 'utf8')) as Workflow;
}

const pipelineFile = workflow('dev-build-deploy');
const suiteFile = workflow('pr-test-suite');
const pipeline = pipelineFile.jobs;
const suite = suiteFile.jobs;
const unit = workflow('tests-unit').jobs;
const delivery = workflow('build-deploy').jobs;
const isWindows = process.platform === 'win32';

// The verifier in scripts/ci_pr_evidence.py reads the number, the tested merge,
// and the action from the front of this title. A changed title silently stops
// label reuse, so it changes only together with the verifier.
const RUN_NAME =
  "PR ${{ github.event.pull_request.number }} ${{ github.sha }} ${{ github.event.action }}" +
  "${{ (github.event.action == 'labeled' || github.event.action == 'unlabeled') && format(' {0}', github.event.label.name) || '' }}" +
  ' | ${{ github.event.pull_request.title }}';
const LABEL_KEY =
  "${{ (github.event.action == 'labeled' || github.event.action == 'unlabeled') && " +
  "format('label-{0}', github.event.pull_request.head.sha) || 'revision' }}";
const LABEL_CANCEL = "${{ github.event.action != 'labeled' && github.event.action != 'unlabeled' }}";
const INSTALLER_LABELS = `fromJSON('["signed-macos-pkg","build-linux-deb","signed-windows-ev"]')`;
// contract-changes skips on a release PR, so its outputs are empty there and no
// condition that reads one can skip a job.
const CONTRACT_GATE = "github.event_name == 'pull_request' && github.base_ref != 'main'";
const contractClause = (output: string) => `needs.contract-changes.outputs.${output} != 'false'`;
const FRESH_CONTRACT_JOBS: Record<string, string> = {
  'release-server-install': 'release-install', 'nginx-logging': 'nginx', 'spa-wrapper': 'spa',
};
const REUSED_CONTRACT_JOBS: Record<string, string> = {
  'windows-signing-contract': 'signing', 'locked-server-install': 'locked-install',
};
const SUPERSEDED_CLAUSE = "needs.evidence.outputs.superseded != 'true'";

/** The arguments the evidence step passes to the verifier, one per entry. */
function verifierArguments() {
  const step = suite.evidence.steps!.find(s => s.id === 'source')!;
  return execFileSync('bash', ['-ec', 'python3() { printf "%s\\n" "$@"; }\n' + step.run], {
    encoding: 'utf8', env: { PATH: process.env.PATH },
  }).trim().split('\n');
}

function values(args: string[], flag: string) {
  return args.flatMap((arg, index) => arg === flag ? [args[index + 1]] : []);
}

/**
 * The names GitHub gives a job's runs, with each run's runner: one per matrix
 * combination, values in the matrix's key order, and the matrix `os` as the
 * runner when there is one.
 */
function jobRuns(id: string, job: WorkflowJob) {
  if (!job.strategy) return [{ name: id, runner: job['runs-on']! }];
  let combinations: Record<string, string | number>[] = [{}];
  for (const [key, values] of Object.entries(job.strategy.matrix)) {
    combinations = combinations.flatMap(combination => values.map(value => ({ ...combination, [key]: value })));
  }
  return combinations.map(combination => ({
    name: `${id} (${Object.values(combination).join(', ')})`,
    runner: String(combination.os ?? job['runs-on']),
  }));
}

/**
 * The staging jobs a release PR skips when it reuses staging results, by name and
 * runner. Any condition that reads the reuse input can skip its job on reuse, and
 * so can a need on such a job, so the verifier must select that job. Any other job
 * runs fresh.
 */
function reusedStagingJobs(jobs: Record<string, WorkflowJob>) {
  const skipsOnReuse = (job: WorkflowJob): boolean =>
    job.if?.includes('inputs.reuse-staging') === true ||
    [job.needs ?? []].flat().some(need => skipsOnReuse(jobs[need]));
  const reused = new Map<string, string>();
  for (const [id, job] of Object.entries(jobs)) {
    if (!skipsOnReuse(job)) continue;
    for (const { name, runner } of jobRuns(id, job)) reused.set(`run-unit-tests / ${name}`, runner);
  }
  return reused;
}

/**
 * Cowork passes no --complete-prefix, because the staging run's fresh-only unit
 * jobs share the `run-unit-tests / ` prefix. This check keeps the release
 * inventory complete instead. A job condition that does not read the reuse input
 * fails here, because it could still depend on reuse through another job's output
 * or another spelling of the input, so a person must classify it first. The
 * contract jobs that run fresh, and the job whose outputs they read, are classified.
 */
function expectCompleteReleaseInventory(jobs: Record<string, WorkflowJob>, args: string[]) {
  for (const [id, job] of Object.entries(jobs)) {
    const fresh = id === 'contract-changes' ? CONTRACT_GATE
      : id in FRESH_CONTRACT_JOBS ? '${{ !cancelled() && ' + contractClause(FRESH_CONTRACT_JOBS[id]) + ' }}' : undefined;
    expect(job.if === fresh || job.if?.includes('inputs.reuse-staging'), `${id} uses an unrecognized condition`).toBe(true);
  }
  const reused = reusedStagingJobs(jobs);
  expect(values(args, '--group').sort()).toEqual([...reused.keys()].sort());
  const overrides = values(args, '--runner');
  for (const [name, runner] of reused) {
    expect(overrides.find(entry => entry.startsWith(name + '=')) ?? `${name}=ubuntu-latest`).toBe(`${name}=${runner}`);
  }
}

describe('browser fixture groups', () => {
  const suites = readdirSync(new URL('../../e2e/config/', import.meta.url))
    .flatMap(file => /^playwright\.(.+)\.config\.ts$/.exec(file)?.slice(1) ?? []).map(name => ({ name }));
  const groups = [...Object.keys(FIXTURE_GROUPS), REST_GROUP];
  const names = (group?: string) => suitesInGroup(suites, group).map(({ name }) => name);

  it('gives every group a machine in CI', () => {
    expect(unit['browser-fixtures'].strategy!.matrix).toEqual({ group: groups });
    const run = unit['browser-fixtures'].steps!.find(step => step.run?.startsWith('npm run test:fixtures'))!;
    expect(run.env!.FIXTURE_GROUP).toBe('${{ matrix.group }}');
  });

  it('runs every suite in exactly one group, a suite that no group names included', () => {
    expect(groups.flatMap(names).sort()).toEqual(names().sort());
    expect(suitesInGroup([...suites, { name: 'brand-new' }], REST_GROUP)).toContainEqual({ name: 'brand-new' });
  });

  it('refuses a group that does not exist, a suite with no config, and a suite in two groups', () => {
    expect(() => suitesInGroup(suites, 'libary-reader')).toThrow(/No browser fixture group is named libary-reader/);
    expect(() => suitesInGroup(suites, undefined, { pages: ['home-topp'] })).toThrow(/no config: home-topp/);
    expect(() => suitesInGroup(suites, REST_GROUP, { a: ['modal'], b: ['modal'] })).toThrow(/more than once: modal/);
  });
});

const GITHUB_STUB = 'gh() { echo "$RESPONSE"; }';

/**
 * Run a workflow step's shell as GitHub does (`bash -e`), after a shell function
 * that stands in for a command: by default `gh`, printing RESPONSE. Return the
 * exit status, stdout, and the step's outputs.
 */
function runStep(run: string, env: Record<string, string>, stub = GITHUB_STUB) {
  const folder = mkdtempSync(join(tmpdir(), 'pr-workflow-step-'));
  const output = join(folder, 'output');
  try {
    const result = spawnSync('bash', ['-ec', stub + '\n' + run], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH, RUNNER_TEMP: folder, GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: join(folder, 'summary'), ...env,
      },
    });
    let written = '';
    try {
      written = readFileSync(output, 'utf8').trim();
    } catch {
      // A step that writes no output leaves no file.
    }
    return { status: result.status, stdout: result.stdout, output: written };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

interface GitHubContext {
  run_id: number;
  event: { action: string; label: { name?: string }; pull_request: { number: number } };
}

/**
 * Replace each `${{ }}` in a workflow value with its result. GitHub's `&&` and `||`
 * return an operand, as JavaScript's do, so only its functions need a stand-in.
 */
function evaluate(value: string, github: GitHubContext): string {
  const functions = {
    contains: (list: unknown[], item: unknown) => list.includes(item),
    format: (text: string, ...values: unknown[]) => text.replace(/\{(\d+)\}/g, (_match, index) => String(values[Number(index)])),
    fromJSON: JSON.parse,
  };
  return value.replace(/\$\{\{(.+?)\}\}/g, (_match, expression: string) =>
    String(new Function('github', ...Object.keys(functions), `return ${expression}`)(github, ...Object.values(functions))));
}

describe('PR tests', () => {
  it.skipIf(isWindows)('requires every unit job and matrix runner that staging can satisfy', () => {
    const args = verifierArguments();
    expect(values(args, '--group')).toContain('run-unit-tests / test');
    expectCompleteReleaseInventory(unit, args);
    expect(values(args, '--promotion-wait-seconds')).toEqual(['0']);
    expect(unit.lint.if).toBeUndefined();
    expect(unit.build.if).toBeUndefined();
    expect(unit['browser-fixtures'].if).toBeUndefined();
  });

  it('runs every contract job unless contract-changes says its files did not change', () => {
    expect(unit['contract-changes'].if).toBe(CONTRACT_GATE);
    expect(unit['contract-changes'].needs).toBeUndefined();
    for (const [id, output] of Object.entries({ ...FRESH_CONTRACT_JOBS, ...REUSED_CONTRACT_JOBS })) {
      expect(unit['contract-changes'].outputs![output], id).toBe('${{ steps.diff.outputs.' + output + ' }}');
      expect(unit[id].needs, id).toBe('contract-changes');
      // Without !cancelled(), a skipped or failed contract-changes would skip the job.
      const reuse = id in REUSED_CONTRACT_JOBS ? '!inputs.reuse-staging && ' : '';
      expect(unit[id].if, id).toBe('${{ !cancelled() && ' + reuse + contractClause(output) + ' }}');
    }
    // The diff needs the tested merge and its first parent, not the PR head.
    expect(unit['contract-changes'].steps![0])
      .toEqual({ uses: 'actions/checkout@v4', with: { 'fetch-depth': 2, 'persist-credentials': false } });
    // No job but these waits for contract-changes.
    const waiting = Object.keys(unit).filter(id => [unit[id].needs ?? []].flat().includes('contract-changes'));
    expect(waiting.sort()).toEqual(Object.keys({ ...FRESH_CONTRACT_JOBS, ...REUSED_CONTRACT_JOBS }).sort());
  });

  it.skipIf(isWindows).each([
    ['scripts/install_release_server.py', ['release-install', 'signing']],
    ['scripts/test_install_release_server.py', ['release-install', 'signing']],
    ['scripts/windows-setup-contract.mjs', ['release-install', 'signing']],
    ['scripts/install_locked_server.py', ['locked-install', 'signing']],
    ['scripts/test_install_locked_server_wheels.py', ['locked-install', 'signing']],
    ['scripts/test-nginx-logging.py', ['nginx', 'signing']],
    ['scripts/nginx-frontend.conf', ['nginx', 'signing']],
    ['scripts/nginx-diagnostics.sh', ['nginx', 'signing']],
    ['nginx.conf', ['nginx']],
    ['scripts/spa_wrapper.py', ['spa', 'signing']],
    ['scripts/test_spa_wrapper.py', ['spa', 'signing']],
    ['src/renderer/index-web.html', ['spa']],
    ['.github/workflows/tests-unit.yml', ['release-install', 'locked-install', 'nginx', 'spa', 'signing']],
    ['.github/workflows/build-windows-installer.yml', ['signing']],
    ['src/main/ui-file-protocol.ts', ['signing']],
    ['src/shared/shell-update-feed.ts', ['signing']],
    ['src/renderer/cowork/preview/runtime/frameEntry.ts', ['signing']],
    ['src/renderer/cowork/factory/library/mermaid/build.mjs', ['signing']],
    ['package.json', ['signing']],
    ['package-lock.json', ['signing']],
    ['build/entitlements.plist', ['signing']],
    ['vendor/package.tgz', ['signing']],
    ['build-config.json', ['signing']],
    ['tsconfig.main.json', ['signing']],
    ['vitest.config.ts', ['signing']],
    ['electron-builder.yml', ['signing']],
    ['assets/icon.png', ['signing']],
    ['tests/setup-env.ts', ['signing']],
    ['src/renderer/cowork/App.jsx', []],
    ['docs/testing.md', []],
    ['mobile/package.json', []],
    ['scripts-old/nginx-frontend.conf', []],
  ] as const)('starts a contract job when the tested merge changes a file it reads: %s', (path, changed) => {
    const git = [
      'git() {',
      '  [[ "$*" == "diff --name-only --no-renames -z HEAD^1 HEAD" ]] || return 1',
      "  printf '%s\\0' README.md \"$TEST_FILE\"",
      '}',
    ].join('\n');
    const run = runStep(unit['contract-changes'].steps!.find(s => s.id === 'diff')!.run!, { TEST_FILE: path }, git);
    expect(run.status).toBe(0);
    const outputs = Object.fromEntries(run.output.split('\n').map(line => line.split('=')));
    expect(Object.keys(outputs).sort()).toEqual(Object.keys(unit['contract-changes'].outputs!).sort());
    expect(Object.keys(outputs).filter(key => outputs[key] === 'true').sort()).toEqual([...changed].sort());
    expect(Object.values(outputs).every(value => value === 'true' || value === 'false')).toBe(true);
  });

  it.skipIf(isWindows)('starts every contract job when the changed paths are unavailable', () => {
    const run = runStep(unit['contract-changes'].steps!.find(s => s.id === 'diff')!.run!, {}, 'git() { return 2; }');
    expect(run).toMatchObject({ status: 0, output: '' });
  });

  it.skipIf(isWindows)('fails the release inventory for any reuse condition that no group names', () => {
    const args = verifierArguments();
    const unlisted = { 'runs-on': 'ubuntu-latest', if: '${{ inputs.reuse-staging != true }}' };
    expect(reusedStagingJobs({ ...unit, unlisted }).has('run-unit-tests / unlisted')).toBe(true);
    expect(() => expectCompleteReleaseInventory({ ...unit, unlisted }, args)).toThrow(/to deeply equal/);
    // A job that needs a reused job skips with it.
    const dependent = { 'runs-on': 'ubuntu-latest', needs: 'test' };
    expect(reusedStagingJobs({ ...unit, dependent }).has('run-unit-tests / dependent')).toBe(true);
    expect(() => expectCompleteReleaseInventory({ ...unit, dependent }, args)).toThrow(/to deeply equal/);
    // A condition that reaches the input through another job's output, or spells
    // it differently, is not recognized and fails until a person classifies it.
    const plan = { 'runs-on': 'ubuntu-latest', outputs: { fresh: '${{ !inputs.reuse-staging }}' } };
    const indirect = { 'runs-on': 'ubuntu-latest', needs: 'plan', if: "${{ needs.plan.outputs.fresh == 'true' }}" };
    expect(() => expectCompleteReleaseInventory({ ...unit, plan, indirect }, args))
      .toThrow(/indirect uses an unrecognized condition/);
    const bracket = { 'runs-on': 'ubuntu-latest', if: "${{ !inputs['reuse-staging'] }}" };
    expect(() => expectCompleteReleaseInventory({ ...unit, bracket }, args))
      .toThrow(/bracket uses an unrecognized condition/);
  });

  it.skipIf(isWindows)('matches label runs by the title, the PR tests job, and a fresh test job', () => {
    const args = verifierArguments();
    expect(pipelineFile['run-name']).toBe(RUN_NAME);
    expect(pipeline['pr-tests'].name).toBe('PR tests');
    expect(values(args, '--pr-workflow')).toEqual(['dev-build-deploy.yml']);
    expect(values(args, '--pr-group')).toEqual([pipeline['pr-tests'].name]);
    // A label run that ran its tests fresh shows these jobs; one that reused a
    // result skips them. Each name is the caller job, the suite job, and the unit
    // job. The shards and the typecheck show as soon as they start; `test`, which
    // merges them, shows only once they finish.
    expect(unit.test.needs).toEqual(['typecheck', 'unit-shard']);
    const freshUnitJobs = ['typecheck', ...jobRuns('unit-shard', unit['unit-shard']).map(({ name }) => name), 'test'];
    expect(values(args, '--pr-fresh-group')).toEqual(freshUnitJobs.map(name => `test-suite / run-unit-tests / ${name}`));
    expect(pipeline['test-suite'].uses).toBe('./.github/workflows/pr-test-suite.yml');
    expect(suite['run-unit-tests'].uses).toBe('./.github/workflows/tests-unit.yml');
    expect(unit.test.name).toBeUndefined();
    expect(unit.test['runs-on']).toBe('ubuntu-latest');
    expect(values(args, '--ordinary-wait-seconds')).toEqual(['1500']);
    // The step limit sits above the 25-minute wait and below the job limit, so a
    // slow verifier runs fresh tests instead of failing the suite.
    const source = suite.evidence.steps!.find(s => s.id === 'source')!;
    expect(source['timeout-minutes']).toBeGreaterThan(25);
    expect(suite.evidence['timeout-minutes']).toBeGreaterThan(source['timeout-minutes']!);
  });

  it('keeps a failed evidence check from failing the suite', () => {
    const [checkout, source] = suite.evidence.steps!;
    // This job's outputs decide whether the tests run, so its checkout is pinned
    // to the commit that v4.4.0 names.
    expect(checkout.uses).toBe('actions/checkout@11d5960a326750d5838078e36cf38b85af677262');
    expect(checkout['continue-on-error']).toBe(true);
    expect(source['continue-on-error']).toBe(true);
    expect(suite.evidence.outputs).toEqual({
      'source-url': "${{ steps.source.outcome == 'success' && (steps.source.outputs.ordinary_url || steps.source.outputs.reuse_url) || '' }}",
      ordinary: "${{ steps.source.outcome == 'success' && steps.source.outputs.ordinary == 'true' }}",
      reuse: "${{ steps.source.outcome == 'success' && steps.source.outputs.reuse == 'true' }}",
      superseded: "${{ steps.source.outcome == 'success' && steps.source.outputs.superseded == 'true' }}",
    });
    expect(suiteFile.on.workflow_call!.outputs).toMatchObject({
      'source-url': { value: '${{ jobs.evidence.outputs.source-url }}' },
      superseded: { value: '${{ jobs.evidence.outputs.superseded }}' },
    });
  });

  it('keeps label checks independent of the revision, installer approval, and active deploy', () => {
    const tests = pipeline['test-suite'].concurrency!;
    expect(tests).toEqual({ group: 'pr-tests-${{ github.event.pull_request.number }}-' + LABEL_KEY, 'cancel-in-progress': LABEL_CANCEL });
    expect(pipeline.installers.if).toBe(
      "github.event.action != 'labeled' && github.event.action != 'unlabeled' || " +
      `contains(${INSTALLER_LABELS}, github.event.label.name)`,
    );
    expect(pipeline.installers.concurrency!['cancel-in-progress']).toBe(true);
    // A lock on the caller would hold every job of build-deploy.yml, so the next
    // revision's image would wait for the previous rollout.
    expect(pipeline['build-deploy'].concurrency).toBeUndefined();
    const revision = (job: string) => '${{ github.workflow_ref }}-' + job +
      "-${{ inputs.pr-environment && (github.event.action == 'labeled' || github.event.action == 'unlabeled') && github.run_id || 'revision' }}";
    // A PR caller's first attempt cancels a superseded build. A re-run keeps its
    // original event, which can name an older revision, so it waits instead. Push
    // callers never cancel.
    const cancelSuperseded = "${{ inputs.pr-environment && github.run_attempt == '1' }}";
    expect(delivery.build.concurrency).toEqual({ group: revision('build'), 'cancel-in-progress': cancelSuperseded });
    expect(delivery.scan.concurrency).toEqual({ group: revision('scan'), 'cancel-in-progress': cancelSuperseded });
    // Every pending rollout keeps its place, so an older request cannot displace
    // the current revision. Each writer rechecks its head under the lock.
    expect(delivery['deploy-pr-env'].concurrency).toEqual({
      group: '${{ github.workflow_ref }}-deploy-pr-env', 'cancel-in-progress': false, queue: 'max',
    });
    expect(new Set([tests.group, pipeline.installers.concurrency!.group, delivery['deploy-pr-env'].concurrency!.group]).size).toBe(3);
    expect(pipeline['pr-tests'].needs).toBe('test-suite');
    expect(pipeline['pr-tests'].steps![0].env).toEqual({
      RESULT: '${{ needs.test-suite.result }}',
      SUPERSEDED: '${{ needs.test-suite.outputs.superseded }}',
    });
    expect(pipeline['pr-tests'].steps![1]).toMatchObject({
      if: "needs.test-suite.outputs.source-url != ''",
      env: { SOURCE_URL: '${{ needs.test-suite.outputs.source-url }}' },
      run: expect.stringContaining('GITHUB_STEP_SUMMARY'),
    });
  });

  // Runs in one group cancel each other. A Windows build waits for its reviewer, so
  // only its own label may cancel it. An unrelated label skips the job, and its group
  // belongs to its own run, so it cancels no build even if a skipped job joins it.
  it.each([
    ['synchronize', undefined, 'pr-installers-7'],
    ['opened', undefined, 'pr-installers-7'],
    ['labeled', 'signed-macos-pkg', 'pr-installers-7'],
    ['unlabeled', 'build-linux-deb', 'pr-installers-7'],
    ['labeled', 'signed-windows-ev', 'pr-installers-7-windows'],
    ['unlabeled', 'signed-windows-ev', 'pr-installers-7-windows'],
    ['labeled', 'deploy', 'pr-installers-7-99'],
  ])('puts the installers of a %s event (label %s) in the group %s', (action, label, group) => {
    expect(evaluate(pipeline.installers.concurrency!.group, {
      run_id: 99, event: { action, label: { name: label }, pull_request: { number: 7 } },
    })).toBe(group);
  });

  it('cancels the label-run checks of the previous head on a push', () => {
    const stop = pipeline['stop-label-checks'];
    const sha = '0'.repeat(40);
    expect(stop.if).toBe("github.event.action == 'synchronize' && github.event.pull_request.labels[0] != null");
    expect(stop.permissions).toEqual({});
    expect(stop.concurrency!['cancel-in-progress']).toBe(true);
    const labelGroup = pipeline['test-suite'].concurrency!.group.replace(LABEL_KEY, 'label-' + sha);
    expect(stop.concurrency!.group.replace('${{ github.event.before }}', sha)).toBe(labelGroup);
  });

  it.skipIf(isWindows).each([
    ['success', '', 0],
    ['success', 'false', 0],
    ['success', 'true', 1],
    ['failure', 'false', 1],
    ['cancelled', '', 1],
    ['skipped', '', 1],
  ] as const)('judges a %s suite with superseded=%j', (result, superseded, status) => {
    const run = runStep(pipeline['pr-tests'].steps![0].run!, { RESULT: result, SUPERSEDED: superseded });
    expect(run.status === 0 ? 0 : 1).toBe(status);
    expect(run.stdout.includes('::error title=PR tests canceled::')).toBe(result === 'cancelled');
    expect(run.stdout.includes('::error title=PR tests superseded::')).toBe(superseded === 'true');
  });

  it('fails PR tests when its own run is canceled', () => {
    // An always() job keeps running after a cancel, but its default steps skip,
    // which would leave the job green.
    expect(pipeline['pr-tests'].if).toBe('always()');
    expect(pipeline['pr-tests'].permissions).toEqual({});
    expect(pipeline['pr-tests'].steps!.at(-1)).toEqual({ name: 'Reject cancellation', if: 'cancelled()', run: 'exit 1' });
  });

  // The filter's table runs here, in every fresh unit run, so an edit that narrows
  // the filter fails even when that edit also makes native smoke skip.
  it.skipIf(isWindows).each([
    ['mobile/package.json', true],
    ['missing-diff', true],
    ['.github/actions/retry/action.yml', true],
    ['.github/workflows/pr-test-suite.yml', true],
    ['.github/workflows/mobile-smoke.yml', true],
    ['.github/workflows/build-android.yml', true],
    ['src/renderer/App.tsx', false],
    ['.github/workflows/build-android.yml.bak', false],
  ] as const)('starts native smoke only when the tested merge changes the mobile shell: %s', (path, changed) => {
    const filter = suite['mobile-changes'];
    expect(filter.outputs).toEqual({ changed: '${{ steps.diff.outputs.changed }}' });
    const git = [
      'git() {',
      '  [[ "$*" == "diff --name-only --no-renames -z HEAD^1 HEAD" ]] || return 1',
      '  [[ "$TEST_FILE" != missing-diff ]] || return 2',
      "  printf '%s\\0' \"$TEST_FILE\"",
      '}',
    ].join('\n');
    const run = runStep(filter.steps!.find(s => s.id === 'diff')!.run!, { TEST_FILE: path }, git);
    expect(run.status).toBe(0);
    expect(run.output).toBe(`changed=${changed}`);
  });

  it.skipIf(isWindows).each([
    ['native/computer-helper/Sources/ComputerCore/Chords.swift', true, false],
    ['scripts/build-computer-helper.sh', true, false],
    ['.github/workflows/computer-helper.yml', true, false],
    ['native/computer-helper-windows/src/CoworkComputerHelper/Program.cs', false, true],
    ['scripts/build-computer-helper-windows.sh', false, true],
    ['scripts/computer-helper-contract-check.mjs', false, true],
    ['src/main/__fixtures__/computer-contract/observe.json', false, true],
    ['src/main/__fixtures__/start-menu-apps.json', false, true],
    ['.github/workflows/computer-helper-windows.yml', false, true],
    ['.github/workflows/pr-test-suite.yml', true, true],
    ['missing-diff', true, true],
    // Main's computer control and the contract it speaks: the Windows helper's contract check runs.
    ['src/main/computer-bridge.ts', false, true],
    ['src/main/computer-platform-win32.ts', false, true],
    ['src/shared/computer-contract.ts', false, true],
    ['src/main/app.ts', false, false],
  ] as const)('runs a computer helper\'s tests (macOS, Windows) only when the tested merge changes it: %s', (path, changed, windows) => {
    const filter = suite['computer-helper-changes'];
    const git = [
      'git() {',
      '  [[ "$*" == "diff --name-only --no-renames -z HEAD^1 HEAD" ]] || return 1',
      '  [[ "$TEST_FILE" != missing-diff ]] || return 2',
      "  printf '%s\\0' \"$TEST_FILE\"",
      '}',
    ].join('\n');
    const run = runStep(filter.steps!.find(s => s.id === 'diff')!.run!, { TEST_FILE: path }, git);
    expect(run.status).toBe(0);
    expect(run.output).toBe(`changed=${changed}\nwindows=${windows}`);
    expect(suite['computer-helper'].needs).toEqual(['computer-helper-changes']);
    expect(suite['computer-helper-windows'].needs).toEqual(['computer-helper-changes']);
    expect(suite['computer-helper-windows'].if).toBe("${{ !cancelled() && needs.computer-helper-changes.outputs.windows == 'true' }}");
  });

  // GitHub adds success() to a job `if` without a status function, and success()
  // is false once any ancestor is skipped. `evidence` skips on opened, reopened
  // and synchronize events and on every fork PR.
  it('keeps every job below the evidence gate runnable when evidence is skipped', () => {
    const parents = (id: string) => [suite[id].needs ?? []].flat();
    const belowEvidence = (id: string): boolean =>
      parents(id).some(parent => parent === 'evidence' || belowEvidence(parent));
    for (const [id, job] of Object.entries(suite)) {
      if (belowEvidence(id)) expect(job.if, id).toMatch(/^\$\{\{ !cancelled\(\) && /);
      // A fallback on a revision that a newer push replaced skips its fresh tests.
      // mobile-smoke inherits that through mobile-changes, whose output it reads.
      if (parents(id).includes('evidence')) expect(job.if, id).toContain(SUPERSEDED_CLAUSE);
    }
    expect(suite['mobile-smoke'].if).toBe("${{ !cancelled() && needs.mobile-changes.outputs.changed == 'true' }}");
    expect(suite['mobile-smoke'].needs).toEqual(['mobile-changes']);
  });

  it('builds an image on a push to a PR into factory-m0 only with deploy', () => {
    // Another PR's preview can use the image, so a PR into any other branch builds without a label.
    expect(pipeline['build-deploy'].if!.replace(/\s+/g, ' ')).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository && " +
      "github.head_ref != 'staging' && github.head_ref != 'main' && " +
      "(github.event.action != 'labeled' && github.event.action != 'unlabeled' && " +
      "(github.base_ref != 'factory-m0' || " +
      "contains(github.event.pull_request.labels.*.name, 'deploy')) || " +
      "github.event.action == 'labeled' && (github.event.label.name == 'deploy' || ",
    );
  });

  it('rebuilds and redeploys the PR environment when redeploy joins deploy', () => {
    expect(pipeline['build-deploy'].if).toContain(
      "github.event.action == 'labeled' && (github.event.label.name == 'deploy' || " +
      "github.event.label.name == 'redeploy' && contains(github.event.pull_request.labels.*.name, 'deploy'))",
    );
    expect(pipeline['pr-env-status'].if).toContain("github.event.action == 'labeled' && github.event.label.name == 'redeploy'");
  });

  describe('preview deploy guard', () => {
    const rollout = delivery['deploy-pr-env'];
    const guard = rollout.steps![0];

    it('checks the head and labels, not the test merge, before every write', () => {
      expect(guard.id).toBe('freshness');
      expect(rollout.env).toEqual({ DEPLOY_LABEL: 'deploy' });
      expect(guard.run).not.toContain('merge_commit_sha');
      for (const step of rollout.steps!.slice(1)) {
        expect(step.if, step.name ?? step.uses).toContain("steps.freshness.outputs.superseded != 'true'");
      }
      const argocd = rollout.steps!.find(step => step.uses?.startsWith('mindsdb/github-actions/argocd-pr-env-deploy@'))!;
      expect(argocd.id).toBe('argocd');
      expect(rollout.steps!.find(step => step.id === 'rollout')!.if)
        .toBe("steps.freshness.outputs.superseded != 'true' && steps.argocd.outputs.obsolete != 'true'");
    });

    it.skipIf(isWindows).each([
      ['the test merge moved only', 'open', 'head', 'owner/repo', ['deploy'], false],
      ['the head moved', 'open', 'new-head', 'owner/repo', ['deploy'], true],
      ['the PR closed', 'closed', 'head', 'owner/repo', ['deploy'], true],
      ['the label was removed', 'open', 'head', 'owner/repo', [], true],
      ['the label changed case', 'open', 'head', 'owner/repo', ['Deploy'], false],
      ['a pin was added', 'open', 'head', 'owner/repo', ['deploy', 'argocd-envs:x'], true],
      ['the head comes from a fork', 'open', 'head', 'fork/repo', ['deploy'], true],
    ] as const)('skips the rollout only when it is stale: %s', (_case, state, head, headRepository, labels, skips) => {
      const response = JSON.stringify({
        state, head: { sha: head, repo: { full_name: headRepository } }, merge_commit_sha: 'new-merge',
        labels: labels.map(name => ({ name })),
      });
      const run = runStep(guard.run!, {
        RESPONSE: response, GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'merge',
        PR_NUMBER: '1', HEAD_SHA: 'head', EVENT_LABELS: '["deploy"]', DEPLOY_LABEL: rollout.env!.DEPLOY_LABEL,
      });
      expect(run.status).toBe(0);
      expect(run.output).toBe(skips ? 'superseded=true' : '');
      expect(run.stdout.includes('::warning title=PR changed::')).toBe(skips);
    });
  });

  describe('preview environment comment', () => {
    const status = pipeline['pr-env-status'];

    it('comments from the status that the PR has when the comment is written', () => {
      expect(status.needs).toBe('build-deploy');
      expect(status.steps![0].env!.DEPLOYED).toBe('${{ needs.build-deploy.outputs.pr-env-deployed }}');
      expect(pipeline['pr-env-comment'].needs).toBe('pr-env-status');
      expect(pipeline['pr-env-comment'].if).toBe(
        "${{ !cancelled() && needs.pr-env-status.result == 'success' && needs.pr-env-status.outputs.status != '' }}",
      );
    });

    // GitHub adds success() to a job `if` without a status function, and success()
    // is false once any ancestor is skipped. Removing `deploy` skips build-deploy,
    // and the comment must still report the environment absent.
    it('keeps every job below a conditional job runnable when that job is skipped', () => {
      const parents = (id: string) => [pipeline[id].needs ?? []].flat();
      const belowConditional = (id: string): boolean =>
        parents(id).some(parent => pipeline[parent].if !== undefined || belowConditional(parent));
      const checked = Object.keys(pipeline).filter(belowConditional);
      expect(checked).toEqual(expect.arrayContaining(['pr-env-status', 'pr-env-comment']));
      for (const id of checked) expect(pipeline[id].if, id).toMatch(/^(\$\{\{ )?(!cancelled\(\)|always\(\)) /);
    });

    it.skipIf(isWindows).each([
      ['open', 'head', ['deploy'], 'true', 'up'],
      ['open', 'head', ['Deploy'], 'true', 'up'],
      ['open', 'head', ['deploy'], '', ''],
      ['open', 'head', [], 'true', 'absent'],
      ['open', 'new-head', ['deploy'], 'true', ''],
      ['closed', 'head', ['deploy'], 'true', ''],
    ] as const)('reports a %s PR at %s with labels %j and deployed=%j as %j', (state, head, labels, deployed, expected) => {
      const response = JSON.stringify({ state, head: { sha: head }, labels: labels.map(name => ({ name })) });
      const run = runStep(status.steps![0].run!, {
        RESPONSE: response, GITHUB_REPOSITORY: 'owner/repo', PR_NUMBER: '1', HEAD_SHA: 'head', DEPLOYED: deployed,
      });
      expect(run.status).toBe(0);
      expect(run.output).toBe(`status=${expected}`);
    });
  });
});

describe('paired Factory contract', () => {
  const steps = suite['factory-contract'].steps!;
  const named = (name: string) => steps.find(step => step.name === name)!;

  it('runs the script from this PR\'s merge, so a PR that changes it runs its own copy', () => {
    const checkout = steps.find(step => step.with?.path === 'tooling')!;
    expect(checkout.uses).toMatch(/^actions\/checkout@/);
    expect(checkout.with).not.toHaveProperty('ref');
    expect(checkout.with!['sparse-checkout']).toBe('scripts/factory_paired_contract.py');
  });

  it('merges both sides with their factory-m0 before it installs, then runs the paired tests', () => {
    const merge = named('Merge each side with its factory-m0');
    expect(merge.env).toEqual({ PR_HEAD: '${{ github.event.pull_request.head.sha }}', HEAD_REF: '${{ github.head_ref }}' });
    expect(merge.run).toBe(
      'python3 tooling/scripts/factory_paired_contract.py prepare --pr-side cowork --cowork-head "$PR_HEAD" --pair-branch "$HEAD_REF"',
    );
    expect(steps.map(step => step.name ?? step.uses!.split('@')[0])).toEqual([
      'actions/checkout', 'Merge each side with its factory-m0', 'actions/setup-node', 'astral-sh/setup-uv', 'Run the paired Factory tests',
    ]);
    expect(named('Run the paired Factory tests').run).toBe('python3 tooling/scripts/factory_paired_contract.py test');
  });

  it('cannot fail and leave PR tests green', () => {
    const job = suite['factory-contract'];
    expect(job.if).toBe("github.base_ref == 'factory-m0'");
    expect(job).not.toHaveProperty('continue-on-error');
    expect(job).not.toHaveProperty('permissions');
    for (const step of steps) {
      expect(step).not.toHaveProperty('continue-on-error');
      expect(step).not.toHaveProperty('if');
    }
  });

  it('verifies the script\'s merge rules on every PR', () => {
    const typecheck = unit.typecheck.steps!.map(step => step.run);
    expect(typecheck).toContain('python3 -m unittest discover -s scripts -p test_factory_paired_contract.py');
  });
});
