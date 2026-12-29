import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';

// Regression guard: a PR platform that is not label-gated publishes on every push.
//
// The upload jobs in build-installers.yml carry no `if:` of their own — they
// only `needs:` their build — so a platform's label gate is what stops the
// upload too. `upload-installer-to-s3.yml` writes a
// preview build into `previews/` in the production installer bucket, then the
// PR comment posts its public CloudFront URL. Leaving linux ungated therefore
// published two downloadable debs from the prod bucket on every internal push,
// which reads as a build-cost question and is not one.
//
// An earlier version of this file's gate also looked for a label name that did
// not exist (`linux-deb` vs `build-linux-deb`), so the job silently never ran.
// Both failures are invisible in a green CI run, hence a test.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CALLER = path.join(REPO, '.github/workflows/pr-installers.yml');
const ORCHESTRATOR = path.join(REPO, '.github/workflows/build-installers.yml');
const SIGNER = path.join(REPO, '.github/workflows/build-windows-installer.yml');
const windowsApproval = 'needs.gate.outputs.windows_signing_sha == github.sha';

/** Every platform toggle build-installers.yml accepts. */
const platformInputs = (): string[] => {
  const text = readFileSync(ORCHESTRATOR, 'utf8');
  const inputs = text.slice(text.indexOf('inputs:'), text.indexOf('outputs:'));
  // Intermediate lines must be nested deeper, or a lazy match runs past the
  // next key and silently skips the input in between.
  return [...inputs.matchAll(/^ {6}(\w+):\n(?: {8}.*\n)*? {8}type: boolean/gm)].map((m) => m[1]).sort();
};

/** What the PR caller passes for each of them. */
const callerBlock = (): string => {
  const text = readFileSync(CALLER, 'utf8');
  const start = text.indexOf('  build-installers:');
  return text.slice(start, text.indexOf('secrets: inherit', start));
};

describe('every PR installer platform is gated by a label', () => {
  // Anti-vacuous: an empty list would pass the assertion below trivially.
  it('finds the platform toggles', () => {
    expect(platformInputs()).toEqual(['linux_amd64', 'linux_arm64', 'macos', 'windows']);
  });

  // THE regression: an omitted input inherits `default: true` and publishes.
  it('passes a label-derived value for each, including the approved Windows commit', () => {
    const block = callerBlock();
    for (const [input, decision] of Object.entries({
      macos: 'macos', linux_amd64: 'linux', linux_arm64: 'linux',
    })) {
      expect(block).toContain(input + ": ${{ needs.gate.outputs." + decision + " == 'true' }}");
    }
    expect(block).toContain('windows: ${{ ' + windowsApproval + ' }}');
  });

  it('runs the installer workflow only for a requested platform', () => {
    const block = callerBlock().split('uses:')[0];
    for (const condition of ["needs.gate.outputs.macos == 'true'", "needs.gate.outputs.linux == 'true'", windowsApproval]) {
      expect(block).toContain(condition);
    }
  });

  // The caller starts this workflow when a PR opens, reopens, or gets a push, and
  // when an installer label changes. A push or a macOS or Linux label change cancels
  // the older build of both, so it rebuilds every labeled one. A Windows label change
  // cancels neither, and building them would list its older commit over a newer push's.
  it.skipIf(process.platform === 'win32').each([
    [['signed-macos-pkg', 'build-linux-deb'], '', true, true],
    [['signed-macos-pkg', 'deploy'], '', true, false],
    [['build-linux-deb', 'signed-windows-ev'], '', false, true],
    [['signed-windows-ev', 'documentation'], '', false, false],
    [[], '', false, false],
    [['signed-macos-pkg', 'build-linux-deb', 'signed-windows-ev'], '', true, true],
    [['signed-macos-pkg', 'build-linux-deb', 'signed-windows-ev'], 'build-linux-deb', true, true],
    [['signed-macos-pkg', 'build-linux-deb', 'signed-windows-ev'], 'signed-windows-ev', false, false],
    [['signed-macos-pkg', 'build-linux-deb'], 'signed-windows-ev', false, false],
  ] as const)('selects the macOS and Linux platforms to build: labels %j, changed label "%s"', (labels, changed, macos, linux) => {
    const workflow = yaml.load(readFileSync(CALLER, 'utf8')) as {
      jobs: { gate: { steps: { id: string; if: string; run: string; env: Record<string, string> }[] } };
    };
    const select = workflow.jobs.gate.steps.find(step => step.id === 'platforms')!;
    expect(select.if).toBe(
      'github.event.pull_request.head.repo.full_name == github.repository && ' +
      "github.head_ref != 'staging' && github.head_ref != 'main'",
    );
    expect(select.env).toEqual({
      LABELS: '${{ toJSON(github.event.pull_request.labels.*.name) }}',
      EVENT_LABEL: '${{ github.event.label.name }}',
    });
    const folder = mkdtempSync(path.join(tmpdir(), 'installer-platforms-'));
    const output = path.join(folder, 'output');
    try {
      execFileSync('bash', ['-ec', select.run], {
        env: { PATH: process.env.PATH, LABELS: JSON.stringify(labels), EVENT_LABEL: changed, GITHUB_OUTPUT: output },
      });
      expect(readFileSync(output, 'utf8').trim().split('\n')).toEqual([`macos=${macos}`, `linux=${linux}`]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

it('pairs Factory previews with the Factory sidecar and Anton, and other previews with staging', () => {
  // A PR onto factory-m0, and factory-m0's own PR onto staging, are Factory previews.
  const workflow = yaml.load(readFileSync(CALLER, 'utf8')) as {
    jobs: { 'build-installers': { with: Record<string, string> } };
  };
  const inputs = workflow.jobs['build-installers'].with;
  const factory = "(github.base_ref == 'factory-m0' || github.head_ref == 'factory-m0')";
  expect(inputs.server_ref).toBe(`\${{ ${factory} && 'factory-m0' || 'staging' }}`);
  expect(inputs.server_channel).toBe(`\${{ ${factory} && 'git' || 'pypi' }}`);
  expect(inputs.anton_ref).toBe(`\${{ ${factory} && 'factory-m0' || 'staging' }}`);
});


// The release role's trust admits staging and main only, and the preview
// role's policy holds previews/ only, so each build kind has to name its own.
describe('installer upload role', () => {
  it('assumes the preview role for a preview and the release role otherwise', () => {
    const upload = yaml.load(
      readFileSync(path.join(REPO, '.github/workflows/upload-installer-to-s3.yml'), 'utf8'),
    ) as { jobs: { upload: { steps: { uses?: string; with?: Record<string, string> }[] } } };
    const roles = upload.jobs.upload.steps
      .filter((step) => step.uses?.startsWith('aws-actions/configure-aws-credentials@'))
      .map((step) => step.with?.['role-to-assume']);
    expect(roles).toEqual([
      "${{ inputs.build_kind == 'preview' && 'arn:aws:iam::065786718370:role/github-cowork-installer-preview' || 'arn:aws:iam::065786718370:role/github-cowork-installer' }}",
    ]);
  });
});

describe('Windows preview signing approval', () => {
  const workflow = yaml.load(readFileSync(CALLER, 'utf8')) as {
    jobs: { gate: { steps: { id: string; if?: string; run: string }[]; outputs: Record<string, string> } };
  };
  const gate = workflow.jobs.gate;
  const authorize = gate.steps.find(step => step.id === 'authorize-windows')!;
  const signer = yaml.load(readFileSync(SIGNER, 'utf8')) as {
    jobs: Record<string, { environment?: string; steps?: { name?: string; env?: Record<string, string> }[] }>;
  };

  // windows-signing admits only staging and main, so a preview that names it is
  // refused before signing, and a release that names the preview environment
  // waits for a reviewer on every push.
  it('signs previews in the reviewer-gated environment and releases in windows-signing', () => {
    const environments = Object.values(signer.jobs).flatMap((job) => (job.environment ? [job.environment] : []));
    expect(environments).toEqual([
      "${{ inputs.build_kind == 'preview' && 'windows-signing-preview' || 'windows-signing' }}",
    ]);
  });

  // Until the signing environments hold their own eSigner values, staging and
  // prod sign with the repository secrets. The environment value comes first,
  // so it takes over as soon as an environment holds it.
  it('reads each eSigner value from the signing environment first and the repository secret second', () => {
    const sign = signer.jobs.build.steps?.find((step) => step.name === 'Package and sign Windows executables');
    expect(sign?.env).toMatchObject({
      SSL_USERNAME: '${{ secrets.WINDOWS_EV_USERNAME || secrets.SSL_USERNAME }}',
      SSL_PASSWORD: '${{ secrets.WINDOWS_EV_PASSWORD || secrets.SSL_PASSWORD }}',
      SSL_CREDENTIAL_ID: '${{ secrets.WINDOWS_EV_CREDENTIAL_ID || secrets.SSL_CREDENTIAL_ID }}',
      SSL_TOTP_SECRET: '${{ secrets.WINDOWS_EV_TOTP_SECRET || secrets.SSL_TOTP_SECRET }}',
    });
  });

  it('checks who applied the Windows label only on a new eligible labeling event', () => {
    expect(gate.outputs.eligible).toBe("${{ steps.platforms.outcome == 'success' }}");
    expect(gate.outputs.macos).toBe('${{ steps.platforms.outputs.macos }}');
    expect(gate.outputs.linux).toBe('${{ steps.platforms.outputs.linux }}');
    expect(authorize.if).toBe("steps.platforms.outcome == 'success' && github.event.action == 'labeled' && github.event.label.name == 'signed-windows-ev'");
    expect(gate.outputs.windows_signing_sha).toBe('${{ steps.authorize-windows.outputs.sha }}');
  });

  it.skipIf(process.platform === 'win32').each([
    ['write', 'labeled-head', true],
    ['maintain', 'labeled-head', true],
    ['admin', 'labeled-head', true],
    ['triage', 'labeled-head', false],
    ['read', 'labeled-head', false],
    ['write', 'other-head', false],
  ] as const)('checks %s permission and merge parent %s', (permission, parent, approved) => {
    const folder = mkdtempSync(path.join(tmpdir(), 'windows-signing-approval-'));
    const output = path.join(folder, 'output');
    try {
      writeFileSync(output, '');
      const mockGitHub = `gh() {
        case "$2" in
          repos/owner/repo/collaborators/labeler/permission) echo "$PERMISSION" ;;
          repos/owner/repo/git/commits/event-merge) echo "$MERGE_PARENT" ;;
          *) return 1 ;;
        esac
      }`;
      execFileSync('bash', ['-c', mockGitHub + '\n' + authorize.run], {
        env: {
          GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'event-merge', LABELER: 'labeler',
          LABELED_HEAD: 'labeled-head', PERMISSION: permission, MERGE_PARENT: parent,
          GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: path.join(folder, 'summary'),
        },
      });
      expect(readFileSync(output, 'utf8').trim()).toBe(approved ? 'sha=event-merge' : '');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
