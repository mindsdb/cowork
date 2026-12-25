import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { launch, platform } = vi.hoisted(() => ({
  launch: {} as Record<string, unknown>,
  platform: { id: 'darwin' },
}));

vi.mock('../factoryVersion', async (importOriginal) => ({
  ...await importOriginal<typeof import('../factoryVersion')>(), fetchFactoryVersion: vi.fn(),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  host: { isElectron: true, isWeb: false, getApiOrigin: () => 'http://sidecar.test', getPlatform: () => platform.id },
  factoryLaunch: launch,
}));

import { FACTORY_PROJECT_CLAUDE_TRUST_PATH, type ClaudeTrustAnswer } from '../../../../shared/factory-contract';
import type { FactoryLaunchBridge } from '../../../../shared/factory-launch';
import { factoryLaunchHost } from '../../../platform/factory-launch';
import { FACTORY_API_BASELINE_MARKER, fetchFactoryVersion } from '../factoryVersion';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { CLAUDE_TRUST_CHANGED_EVENT } from './claudeTrust';
import { recordsClaudeTrust, useClaudeTrust } from './useClaudeTrust';

const trustUrl = (projectId: string) => 'http://sidecar.test' + FACTORY_PROJECT_CLAUDE_TRUST_PATH.replace('{project_id}', projectId);
const API = { kind: 'repository', target: 'api-1', name: 'api', folder: '/Users/me/code/api', library: false } as const;

/* Every launcher member a shell had before Claude Code's trust read. */
const OLDER_BRIDGE = {
  launch: vi.fn(), stopNow: vi.fn(), stopAllNow: vi.fn(), stop: vi.fn(), stopAll: vi.fn(), heldSetup: vi.fn(), readMemory: vi.fn(),
  readPermission: vi.fn(), previewWorktree: vi.fn(), worktreeAuthority: vi.fn(), reacquireWorktree: vi.fn(), checkBranch: vi.fn(),
  supportsHostedClaude: () => true, checkExtraFolders: vi.fn(), checkLibraryFolder: vi.fn(), resumeAgent: vi.fn(), startAgain: vi.fn(),
} as unknown as FactoryLaunchBridge;

const readClaudeTrust = vi.fn();
let answers: ClaudeTrustAnswer[];
let failReads: boolean;
let reads: string[];

function useLauncher(bridge: FactoryLaunchBridge) {
  for (const key of Object.keys(launch)) delete launch[key];
  Object.assign(launch, factoryLaunchHost(bridge));
}

/* What the hook gives Project `projectId`, with the trust of its first row. */
function Reader({ projectId }: { projectId: string }) {
  const { load } = useClaudeTrust(projectId, { active: true });
  return <p data-testid="load">{load.kind === 'ready' ? `ready ${load.rows[0]?.state.kind}` : load.kind}</p>;
}

beforeEach(() => {
  resetFactoryVersionStoreForTests();
  platform.id = 'darwin';
  vi.mocked(fetchFactoryVersion).mockReset().mockResolvedValue({
    kind: 'version', version: '0123456789ab', markers: [FACTORY_API_BASELINE_MARKER, 'claude-folder-trust'], branch: null, commit: null,
  });
  answers = [{ kind: 'repository', target: 'api-1', trusted: false }];
  failReads = false;
  reads = [];
  readClaudeTrust.mockReset().mockImplementation(async (paths: string[]) => paths.map(() => ({ kind: 'not_trusted' })));
  useLauncher({ ...OLDER_BRIDGE, readClaudeTrust } as unknown as FactoryLaunchBridge);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    reads.push(url);
    if (failReads) return new Response('down', { status: 503 });
    const projectId = url === trustUrl('p1') ? 'p1' : url === trustUrl('p2') ? 'p2' : null;
    if (projectId === null) throw new Error(`Unexpected ${url}`);
    return Response.json({ project_id: projectId, targets: [API], answers });
  });
});
afterEach(() => vi.restoreAllMocks());

describe('useClaudeTrust', () => {
  it('reads nothing and asks nothing on a shell whose launcher has every older member but no trust read', async () => {
    useLauncher(OLDER_BRIDGE);
    expect(recordsClaudeTrust()).toBe(false);
    render(<Reader projectId="p1" />);
    await waitFor(() => expect(screen.getByTestId('load')).toHaveTextContent('off'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.getByTestId('load')).toHaveTextContent('off');
    expect(reads).toEqual([]);
  });

  it("reads the Project's trust on a shell that has the read, and loads while the sidecar's version is read", async () => {
    let version!: (value: Awaited<ReturnType<typeof fetchFactoryVersion>>) => void;
    vi.mocked(fetchFactoryVersion).mockReturnValue(new Promise((resolve) => { version = resolve; }));
    expect(recordsClaudeTrust()).toBe(true);
    render(<Reader projectId="p1" />);
    expect(screen.getByTestId('load')).toHaveTextContent('loading');
    act(() => version({ kind: 'version', version: '0123456789ab', markers: [FACTORY_API_BASELINE_MARKER, 'claude-folder-trust'], branch: null, commit: null }));
    await waitFor(() => expect(screen.getByTestId('load')).toHaveTextContent('ready declined'));
    expect(readClaudeTrust).toHaveBeenCalledWith(['/Users/me/code/api']);
  });

  it('keeps the last ready read of the same Project through a failed read again, and fails a read of another Project', async () => {
    const { rerender } = render(<Reader projectId="p1" />);
    await waitFor(() => expect(screen.getByTestId('load')).toHaveTextContent('ready declined'));
    failReads = true;
    act(() => { window.dispatchEvent(new CustomEvent(CLAUDE_TRUST_CHANGED_EVENT, { detail: 'p1' })); });
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.getByTestId('load')).toHaveTextContent('ready declined');

    rerender(<Reader projectId="p2" />);
    await waitFor(() => expect(screen.getByTestId('load')).toHaveTextContent('failed'));
  });
});
