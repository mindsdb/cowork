/**
 * Invariants of the apt repository publish (publish-apt-repo.yml) and where the
 * prod pipeline calls it. A green run cannot show any of these: a key that leaks
 * into a job with cloud credentials, a release step that starts waiting on the
 * apt publish, or an alert job that stops watching it all still pass CI.
 */
import { readdirSync, readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}

interface Job {
  needs?: string | string[];
  if?: string;
  uses?: string;
  with?: Record<string, string>;
  secrets?: string | Record<string, string>;
  environment?: string | { name: string };
  permissions?: Record<string, string>;
  steps?: Step[];
}

interface Workflow {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
}

const WORKFLOWS = new URL('../../.github/workflows/', import.meta.url);
const PUBLISH = './.github/workflows/publish-apt-repo.yml';

function load(file: string) {
  return yaml.load(readFileSync(new URL(file, WORKFLOWS), 'utf8')) as Workflow;
}

const needsOf = (job: Job) => [job.needs ?? []].flat();

const prod = load('prod-build-deploy.yml').jobs;
const publish = load('publish-apt-repo.yml').jobs;

describe('prod pipeline calls the apt publish', () => {
  const job = prod['publish-apt-repo'];

  it('after both installer uploads, with their versioned URLs', () => {
    expect(job.uses).toBe(PUBLISH);
    expect(needsOf(job)).toEqual(['auto-release', 'build-installers']);
    // No status function: a failed or skipped installer upload skips the publish,
    // so one architecture never publishes without the other.
    expect(job.if).toBeUndefined();
    expect(job.with).toEqual({
      amd64_download_url: '${{ needs.build-installers.outputs.linux_amd64_download_url }}',
      arm64_download_url: '${{ needs.build-installers.outputs.linux_arm64_download_url }}',
    });
    expect(job.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    // Only the signing key's name, never every repository secret.
    expect(job.secrets).toEqual({ APT_SIGNING_KEY: '${{ secrets.APT_SIGNING_KEY }}' });
  });

  it('holds nothing but the alert job, which watches it', () => {
    const waiting = Object.entries(prod).filter(([, j]) => needsOf(j).includes('publish-apt-repo')).map(([id]) => id);
    expect(waiting).toEqual(['notify']);
    expect(prod.notify.if).toBe("${{ !cancelled() && !contains(needs.*.result, 'cancelled') }}");
    expect(prod.notify.with?.status).toBe("${{ contains(needs.*.result, 'failure') && 'failed' || 'recovered' }}");
  });

  it('from one place only', () => {
    const callers = readdirSync(WORKFLOWS)
      .filter(file => /\.ya?ml$/.test(file) && file !== 'publish-apt-repo.yml')
      .filter(file => /uses:\s*\S*publish-apt-repo\.yml/.test(readFileSync(new URL(file, WORKFLOWS), 'utf8')));
    expect(callers).toEqual(['prod-build-deploy.yml']);
    expect(Object.keys(load('publish-apt-repo.yml').on)).toEqual(['workflow_call']);
  });
});

describe('the apt signing key stays in the sign job', () => {
  const text = (job: Job) => JSON.stringify(job);

  it('has the three jobs in order', () => {
    expect(Object.keys(publish)).toEqual(['prepare', 'sign', 'upload']);
    expect(needsOf(publish.sign)).toEqual(['prepare']);
    expect(needsOf(publish.upload)).toEqual(['prepare', 'sign']);
  });

  it('reads the key only in the environment-bound sign job, which has no cloud access', () => {
    const sign = publish.sign;
    expect(sign.environment).toBe('apt-publish');
    expect(sign.permissions).toEqual({ contents: 'read' });
    expect(text(sign)).not.toMatch(/configure-aws-credentials|id-token|\baws\b/);
    // Nothing that installs or runs package code shares a runner with the key.
    expect(text(sign)).not.toMatch(/apt-get|npm|npx|pip|setup-node|setup-python/);
    const signStep = sign.steps!.find(s => s.env?.APT_SIGNING_KEY);
    expect(signStep?.env).toEqual({ APT_SIGNING_KEY: '${{ secrets.APT_SIGNING_KEY }}' });
    expect(signStep?.run).toBe('bash scripts/apt-repo/sign-release.sh index build/apt/mindshub-cowork.asc');
  });

  it('gives the jobs with the upload role no environment and no key', () => {
    for (const id of ['prepare', 'upload']) {
      const job = publish[id];
      expect(job.environment, id).toBeUndefined();
      expect(job.permissions, id).toEqual({ contents: 'read', 'id-token': 'write' });
      expect(text(job), id).not.toContain('APT_SIGNING_KEY');
    }
  });

  it('pins every action to a commit', () => {
    for (const [id, job] of Object.entries(publish)) {
      for (const step of job.steps ?? []) {
        if (step.uses) expect(step.uses, `${id}: ${step.uses}`).toMatch(/@[0-9a-f]{40}$/);
      }
    }
  });
});

describe('the installer workflow stays apart from the apt publish', () => {
  it('has no apt job of its own', () => {
    const text = readFileSync(new URL('build-installers.yml', WORKFLOWS), 'utf8');
    expect(text).not.toMatch(/publish-apt-repo|apt-repo|APT_SIGNING_KEY/);
  });
});
