import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

interface WorkflowJob {
  'runs-on'?: string;
  'timeout-minutes'?: number;
  if?: string;
  name?: string;
  needs?: string;
  uses?: string;
  steps?: { id?: string; run?: string }[];
  concurrency?: { group: string; 'cancel-in-progress': boolean };
  strategy?: { matrix: { os: string[]; python: string[] } };
}

function jobs(file: string) {
  const body = readFileSync(new URL(`../../.github/workflows/${file}.yml`, import.meta.url), 'utf8');
  return (yaml.load(body) as { jobs: Record<string, WorkflowJob> }).jobs;
}

const pipeline = jobs('dev-build-deploy');
const suite = jobs('pr-test-suite');
const unit = jobs('tests-unit');
const isWindows = process.platform === 'win32';

describe('PR tests', () => {
  it.skipIf(isWindows)('requires every unit job and matrix runner that staging can satisfy', () => {
    const step = suite.evidence.steps!.find(s => s.id === 'source')!;
    const args = execFileSync('bash', ['-ec', 'python3() { printf "%s\\n" "$@"; }\n' + step.run], {
      encoding: 'utf8', env: { PATH: process.env.PATH },
    }).trim().split('\n');
    const values = (flag: string) => args.flatMap((arg, index) => arg === flag ? [args[index + 1]] : []);
    const expected = new Map<string, string>();
    for (const [id, job] of Object.entries(unit)) {
      if (job.if !== '${{ !inputs.reuse-staging }}') continue;
      if (job.strategy) {
        for (const os of job.strategy.matrix.os) {
          for (const python of job.strategy.matrix.python) {
            expected.set(`run-unit-tests / ${id} (${os}, ${python})`, os);
          }
        }
      } else {
        expected.set(`run-unit-tests / ${id}`, job['runs-on']!);
      }
    }
    const selected = values('--group');
    expect(selected).toContain('run-unit-tests / test');
    expect(selected.sort()).toEqual([...expected.keys()].sort());
    const overrides = values('--runner');
    for (const [name, runner] of expected) {
      expect(overrides.find(entry => entry.startsWith(name + '=')) ?? `${name}=ubuntu-latest`).toBe(`${name}=${runner}`);
    }
    expect(values('--pr-group')).toEqual([pipeline['pr-tests'].name]);
    expect(values('--ordinary-wait-seconds')).toEqual(['1500']);
    expect(suite.evidence['timeout-minutes']).toBeGreaterThan(25);
    expect(unit['release-server-install'].if).toBeUndefined();
    expect(unit['nginx-logging'].if).toBeUndefined();
    expect(unit['spa-wrapper'].if).toBeUndefined();
    expect(unit.lint.if).toBeUndefined();
    expect(unit.build.if).toBeUndefined();
    expect(unit['browser-fixtures'].if).toBeUndefined();
  });

  it('keeps label checks independent of the revision, installer approval, and active deploy', () => {
    const tests = pipeline['test-suite'].concurrency!;
    expect(tests.group).toContain("github.event.action == 'labeled' || github.event.action == 'unlabeled'");
    expect(tests.group).toContain("github.run_id || 'revision'");
    expect(tests['cancel-in-progress']).toBe(true);
    expect(pipeline.installers.if).toBeUndefined();
    expect(pipeline.installers.concurrency!['cancel-in-progress']).toBe(true);
    expect(pipeline['build-deploy'].concurrency!['cancel-in-progress']).toBe(false);
    expect(new Set([tests.group, pipeline.installers.concurrency!.group, pipeline['build-deploy'].concurrency!.group]).size).toBe(3);
    expect(pipeline['pr-tests'].needs).toBe('test-suite');
    expect(pipeline['pr-tests'].steps![0].run).toBe('test "$RESULT" = success');
    const suiteWorkflow = yaml.load(readFileSync(new URL('../../.github/workflows/pr-test-suite.yml', import.meta.url), 'utf8')) as {
      on: { workflow_call: { outputs: Record<string, { value: string }> } };
      jobs: { evidence: { outputs: Record<string, string> } };
    };
    expect(suiteWorkflow.jobs.evidence.outputs['source-url']).toBe('${{ steps.source.outputs.ordinary_url || steps.source.outputs.reuse_url }}');
    expect(suiteWorkflow.on.workflow_call.outputs['source-url'].value).toBe('${{ jobs.evidence.outputs.source-url }}');
    expect(pipeline['pr-tests'].steps![1]).toMatchObject({
      if: "needs.test-suite.outputs.source-url != ''",
      env: { SOURCE_URL: '${{ needs.test-suite.outputs.source-url }}' },
      run: expect.stringContaining('GITHUB_STEP_SUMMARY'),
    });
  });

  it.skipIf(isWindows).each([
    ['open', 'head', 'merge', ['deploy'], false],
    ['closed', 'head', 'merge', ['deploy'], true],
    ['open', 'new-head', 'merge', ['deploy'], true],
    ['open', 'head', 'new-merge', ['deploy'], true],
    ['open', 'head', 'merge', [], true],
  ] as const)('checks deployment ownership under the queue lock (%s, %s, %s, %j)', (state, head, merge, labels, obsolete) => {
    const rollout = jobs('build-deploy')['deploy-pr-env'];
    const guard = rollout.steps!.find(s => s.id === 'current')!;
    const response = JSON.stringify({ state, head: { sha: head }, merge_commit_sha: merge, labels: labels.map(name => ({ name })) });
    const folder = mkdtempSync(join(tmpdir(), 'pr-rollout-'));
    const output = join(folder, 'output');
    try {
      execFileSync('bash', ['-ec', 'gh() { echo "$RESPONSE"; }\n' + guard.run], {
        env: {
          PATH: process.env.PATH, RESPONSE: response, HEAD_SHA: 'head', GITHUB_SHA: 'merge',
          GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(folder, 'summary'), GITHUB_REPOSITORY: 'owner/repo', PR: '1',
        },
      });
      expect(readFileSync(output, 'utf8').trim()).toBe(`obsolete=${obsolete}`);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
