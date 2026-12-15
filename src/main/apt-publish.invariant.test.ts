/**
 * Invariants of the apt repository publish (publish-apt-repo.yml) and where the
 * prod pipeline calls it. A green run cannot show any of these: a key that leaks
 * into a job with cloud credentials, a release step that starts waiting on the
 * apt publish, or an alert job that stops watching it all still pass CI.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

/**
 * Runs the upload job's real "Upload in manifest order" step against a bucket
 * folder, with `aws` and `gpg` stood in by shell functions. Each write to the
 * bucket is logged as `<key> <source> <cache-control> <content-type>`.
 */
describe.skipIf(process.platform === 'win32')('the upload step', () => {
  const step = publish.upload.steps!.find(s => s.name === 'Upload in manifest order')!;
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const POOL = 'pool/main/m/mindshub-cowork/mindshub-cowork_2.261214.1';
  const AMD64_KEY = 'mindshub-cowork/linux-amd64/mindshub-cowork-2.261214.1-amd64.deb';
  const ARM64_KEY = 'mindshub-cowork/linux-arm64/mindshub-cowork-2.261214.1-arm64.deb';
  const BYHASH = 'dists/stable/main/binary-amd64/by-hash/SHA256/' + sha('packages');
  const INDEX = ['dists/stable/main/binary-amd64/Packages', 'dists/stable/main/binary-amd64/Packages.gz'];
  const RELEASE = ['dists/stable/Release', 'dists/stable/Release.gpg', 'dists/stable/InRelease'];

  const SHIMS = [
    'aws() {',
    '  local sub="$1 $2" key="" cache="" type="" args=()',
    '  shift 2',
    '  while [ $# -gt 0 ]; do',
    '    case "$1" in',
    '      --key) key="$2"; shift 2 ;;',
    '      --cache-control) cache="$2"; shift 2 ;;',
    '      --content-type) type="$2"; shift 2 ;;',
    '      --bucket|--metadata-directive) shift 2 ;;',
    '      --only-show-errors) shift ;;',
    '      *) args+=("$1"); shift ;;',
    '    esac',
    '  done',
    '  case "$sub" in',
    '    "s3api head-object")',
    '      [ -e "$BUCKET_DIR/$key" ] && return 0',
    '      echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2',
    '      return 254 ;;',
    '    "s3 cp")',
    '      local src="${args[0]}" dst="${args[1]}" from="" to=""',
    '      case "$src" in s3://anton-installer/*) from="${src#s3://anton-installer/}"; src="$BUCKET_DIR/$from" ;; esac',
    '      case "$dst" in',
    '        s3://anton-installer/*)',
    '          to="${dst#s3://anton-installer/}"',
    '          mkdir -p "$(dirname "$BUCKET_DIR/$to")"',
    '          cp "$src" "$BUCKET_DIR/$to"',
    '          printf "%s\\t%s\\t%s\\t%s\\n" "$to" "$from" "$cache" "$type" >> "$WRITES" ;;',
    '        *) cp "$src" "$dst" ;;',
    '      esac ;;',
    '    *) echo "unexpected aws $sub" >&2; return 1 ;;',
    '  esac',
    '}',
    'gpg() {',
    '  local out=""',
    '  while [ $# -gt 1 ]; do',
    '    if [ "$1" = --output ]; then out="$2"; fi',
    '    shift',
    '  done',
    '  cp "$1" "$out"',
    '}',
  ].join('\n');

  /** Lays out an index, a bucket and the scripts, then runs the step. */
  function runUpload(opts: { published?: string; base: string; poolBytes?: string }) {
    const dir = mkdtempSync(join(tmpdir(), 'apt-upload-step-'));
    try {
      const put = (path: string, text: string) => {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      };
      const deb = { amd64: 'amd64 deb bytes', arm64: 'arm64 deb bytes' };
      put('bucket/' + AMD64_KEY, deb.amd64);
      put('bucket/' + ARM64_KEY, deb.arm64);
      if (opts.published !== undefined) put('bucket/mindshub-cowork/apt/dists/stable/InRelease', opts.published);
      if (opts.poolBytes !== undefined) put(`bucket/mindshub-cowork/apt/${POOL}_amd64.deb`, opts.poolBytes);
      put('index/manifest', [
        `pool ${POOL}_amd64.deb ${sha(deb.amd64)} ${deb.amd64.length} amd64`,
        `pool ${POOL}_arm64.deb ${sha(deb.arm64)} ${deb.arm64.length} arm64`,
        `byhash ${BYHASH}`,
        ...INDEX.map(path => `index ${path}`),
        ...RELEASE.map(path => `release ${path}`),
      ].join('\n') + '\n');
      put('index/' + BYHASH, 'packages');
      for (const path of [...INDEX, ...RELEASE]) put('index/' + path, path === RELEASE[2] ? 'this run' : path);
      put('build/apt/mindshub-cowork.asc', 'public key');
      mkdirSync(join(dir, 'scripts/apt-repo'), { recursive: true });
      copyFileSync(new URL('../../scripts/apt-repo/check-inputs.sh', import.meta.url), join(dir, 'scripts/apt-repo/check-inputs.sh'));
      put('writes', '');
      const result = spawnSync('bash', ['-ec', SHIMS + '\n' + step.run!], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH, HOME: dir, BUCKET_DIR: join(dir, 'bucket'), WRITES: join(dir, 'writes'),
          AMD64_KEY, ARM64_KEY, BASE_INRELEASE_SHA: opts.base,
        },
      });
      const writes = readFileSync(join(dir, 'writes'), 'utf8').trim().split('\n').filter(Boolean)
        .map(line => { const [key, source, cache, type] = line.split('\t'); return { key, source, cache, type }; });
      return { status: result.status, stderr: result.stdout + result.stderr, writes };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const IMMUTABLE = 'public, max-age=31536000, immutable';
  const SHORT = 'public, max-age=60';
  const key = (path: string) => 'mindshub-cowork/apt/' + path;

  it('uploads in manifest order, with each class cached and typed as it must be', () => {
    const run = runUpload({ base: 'none' });
    expect(run.status, run.stderr).toBe(0);
    expect(run.writes.map(w => w.key)).toEqual([
      key('mindshub-cowork.asc'), key('mindshub-cowork.gpg'),
      key(`${POOL}_amd64.deb`), key(`${POOL}_arm64.deb`),
      key(BYHASH), ...INDEX.map(key), ...RELEASE.map(key),
    ]);
    const byKey = Object.fromEntries(run.writes.map(w => [w.key, w]));
    // The pool is a server-side copy of the versioned key the release published.
    const deb = { cache: IMMUTABLE, type: 'application/vnd.debian.binary-package' };
    expect(byKey[key(`${POOL}_amd64.deb`)]).toEqual({ key: key(`${POOL}_amd64.deb`), source: AMD64_KEY, ...deb });
    expect(byKey[key(`${POOL}_arm64.deb`)]).toEqual({ key: key(`${POOL}_arm64.deb`), source: ARM64_KEY, ...deb });
    expect(byKey[key(BYHASH)].cache).toBe(IMMUTABLE);
    for (const path of [...INDEX, ...RELEASE]) expect(byKey[key(path)].cache, path).toBe(SHORT);
    expect(byKey[key(INDEX[0])].type).toBe('text/plain');
    expect(byKey[key(INDEX[1])].type).toBe('application/gzip');
    expect(byKey[key('dists/stable/Release.gpg')].type).toBe('application/pgp-signature');
    expect(byKey[key('dists/stable/InRelease')].type).toBe('text/plain');
  });

  it('writes nothing when a later release has published since prepare read the index', () => {
    const run = runUpload({ published: 'a later release', base: sha('the index prepare read') });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('the published index moved on');
    expect(run.writes).toEqual([]);
  });

  it('writes nothing when an older first publish is rerun over a published index', () => {
    const run = runUpload({ published: 'a later release', base: 'none' });
    expect(run.status).not.toBe(0);
    expect(run.writes).toEqual([]);
  });

  it('goes on over the index prepare read, and over its own on a rerun of the upload alone', () => {
    expect(runUpload({ published: 'the index prepare read', base: sha('the index prepare read') }).status).toBe(0);
    expect(runUpload({ published: 'this run', base: sha('the index prepare read') }).status).toBe(0);
  });

  it('refuses a pool path that already holds other bytes', () => {
    const run = runUpload({ base: 'none', poolBytes: 'other bytes' });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('Refusing to overwrite');
    expect(run.writes.map(w => w.key)).not.toContain(key('dists/stable/InRelease'));
  });
});
