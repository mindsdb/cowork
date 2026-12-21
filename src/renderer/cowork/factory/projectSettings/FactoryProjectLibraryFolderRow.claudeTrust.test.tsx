import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { readClaudeTrust } = vi.hoisted(() => ({ readClaudeTrust: vi.fn() }));

vi.mock('../factoryVersion', async (importOriginal) => ({
  ...await importOriginal<typeof import('../factoryVersion')>(), fetchFactoryVersion: vi.fn(),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  host: {
    isElectron: true, isWeb: false, homeDir: '/Users/me', getApiOrigin: () => 'http://sidecar.test', getPlatform: () => 'darwin',
    pickCodeFolder: vi.fn(),
  },
  factoryLaunch: { readClaudeTrust, checkLibraryFolder: vi.fn() },
}));

import {
  FACTORY_PROJECT_CLAUDE_TRUST_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PATH, type ClaudeTrustAnswer, type ClaudeTrustTarget,
} from '../../../../shared/factory-contract';
import { FACTORY_API_BASELINE_MARKER, fetchFactoryVersion } from '../factoryVersion';
import { resetClaudeTrustDismissalsForTests } from '../projects/claudeTrust';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { FactoryProjectLibraryFolderRow } from './FactoryProjectLibraryFolderRow';
import { unsavedLibraryFolder } from './libraryFolderTesting';

const FOLDER_URL = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_PATH.replace('{project_id}', 'alpha');
const TRUST_URL = 'http://sidecar.test' + FACTORY_PROJECT_CLAUDE_TRUST_PATH.replace('{project_id}', 'alpha');
const TITLE = 'Trust these folders for Claude Code?';
const LIBRARY = '/Users/me/auth-docs';
const LIBRARY_TARGET: ClaudeTrustTarget = { kind: 'extra_folder', target: LIBRARY, name: 'auth-docs', folder: LIBRARY, library: true };

let answers: ClaudeTrustAnswer[];
let saves: ClaudeTrustAnswer[][];

beforeEach(() => {
  resetFactoryVersionStoreForTests();
  resetClaudeTrustDismissalsForTests();
  vi.mocked(fetchFactoryVersion).mockReset().mockResolvedValue({
    kind: 'version', version: '0123456789ab', markers: [FACTORY_API_BASELINE_MARKER, 'claude-folder-trust'], branch: null, commit: null,
  });
  readClaudeTrust.mockReset().mockImplementation(async (paths: string[]) => paths.map(() => ({ kind: 'not_trusted' })));
  answers = [];
  saves = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === FOLDER_URL && method === 'GET') {
      return Response.json(unsavedLibraryFolder('alpha', { folder: LIBRARY, saved_at: '2026-12-09T20:00:00Z', listed_at: '2026-12-09T20:00:01Z' }));
    }
    if (url !== TRUST_URL) throw new Error(`Unexpected ${method} ${url}`);
    if (method === 'PUT') {
      const sent = (JSON.parse(String(init?.body)) as { answers: ClaudeTrustAnswer[] }).answers;
      saves.push(sent);
      answers = sent;
    }
    return Response.json({ project_id: 'alpha', targets: [LIBRARY_TARGET], answers });
  });
});
afterEach(() => vi.restoreAllMocks());

describe("the Library folder row's Claude Code trust", () => {
  it('shows a declined Library folder as not trusted, and Trust saves a Trust and moves focus to the row title', async () => {
    const user = userEvent.setup();
    answers = [{ kind: 'extra_folder', target: LIBRARY, trusted: false }];
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    expect(await screen.findByText(/^Not trusted for Claude Code/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Trust ~/auth-docs for Claude Code' }));
    expect(saves).toEqual([[{ kind: 'extra_folder', target: LIBRARY, trusted: true }]]);
    await waitFor(() => expect(screen.queryByText(/^Not trusted for Claude Code/)).toBeNull());
    expect(screen.getByText('Library folder', { selector: 'strong' })).toHaveFocus();
  });

  it('offers Answer on an unanswered Library folder, which opens the question with the folder under its own heading', async () => {
    const user = userEvent.setup();
    render(<FactoryProjectLibraryFolderRow projectName="auth" projectId="alpha" />);
    expect(await screen.findByText('Claude Code asks each session')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Answer whether Claude Code may work in ~/auth-docs' }));
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    const section = within(dialog).getByRole('region', { name: 'Library folder' });
    await user.click(within(within(section).getByRole('group', { name: '~/auth-docs' })).getByRole('button', { name: 'Trust' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save answers' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
    expect(saves).toEqual([[{ kind: 'extra_folder', target: LIBRARY, trusted: true }]]);
    await waitFor(() => expect(screen.queryByText('Claude Code asks each session')).toBeNull());
  });
});
