import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MemoryFolders, Standard, StandardKind } from '../../../../shared/factory-contract';

vi.mock('./standardsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('./standardsApi')>(),
  listStandards: vi.fn(),
  saveStandard: vi.fn(),
  clearStandard: vi.fn(),
  readMemoryFolders: vi.fn(),
  setMemoryFolder: vi.fn(),
  clearMemoryFolder: vi.fn(),
}));
vi.mock('../../../platform/host', () => ({
  getAccessToken: () => Promise.resolve(null),
  onMindsHubCredentialChanged: () => () => {},
  host: { getApiOrigin: () => 'http://127.0.0.1:26866', pickCodeFolder: vi.fn() },
}));
/* The editor and the diff are CodeMirror views, which their own tests cover. */
vi.mock('../../components/markdown/LazyMarkdownEditor', () => ({
  default: ({ initialText, onChange, ariaLabel }: { initialText: string; onChange: (text: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} defaultValue={initialText} onChange={(event) => onChange(event.target.value)} />
  ),
}));
vi.mock('../library/LibraryDiff', () => ({
  LibraryDiff: ({ before, after }: { before: { label: string; text: string }; after: { label: string; text: string } }) => (
    <div data-testid="diff">{before.label}: {before.text} | {after.label}: {after.text}</div>
  ),
}));

import { host } from '../../../platform/host';
import { FactoryStandardsPane, type MemoryMode } from './FactoryStandardsPane';
import {
  clearMemoryFolder, clearStandard, listStandards, readMemoryFolders, saveStandard, setMemoryFolder, StandardsRequestRefused,
} from './standardsApi';

function standard(kind: StandardKind, text = '', fields: Partial<Standard> = {}): Standard {
  return {
    kind, text, bytes: new TextEncoder().encode(text).length, source_name: text ? '_' + kind + '.md' : null,
    version: text ? 1 : null, updated_at: null, over_cap_on_disk: false, ...fields,
  };
}

const FOLDERS: MemoryFolders = { default: null, project: null, effective: null };
let rows: Standard[];

beforeEach(() => {
  vi.clearAllMocks();
  rows = [standard('coding', 'Run the tests.'), standard('writing', 'Use full sentences.'), standard('review')];
  vi.mocked(listStandards).mockImplementation(async () => rows);
  vi.mocked(readMemoryFolders).mockResolvedValue(FOLDERS);
});

function renderPane({ memoryMode = 'off' as MemoryMode, canEnableMemory = true } = {}) {
  const onMemoryModeChange = vi.fn();
  render(<FactoryStandardsPane memoryMode={memoryMode} canEnableMemory={canEnableMemory} onMemoryModeChange={onMemoryModeChange} />);
  return { onMemoryModeChange };
}

function rowOf(name: string): HTMLElement {
  return screen.getByRole('heading', { name }).closest('.factory-standards__row') as HTMLElement;
}

function file(name: string, text: string): File {
  return new File([text], name, { type: 'text/markdown' });
}

async function importFile(user: ReturnType<typeof userEvent.setup>, buttonName: string, row: string, picked: File) {
  await user.click(within(rowOf(row)).getByRole('button', { name: buttonName }));
  await user.upload(screen.getByLabelText('Import a file', { selector: 'input' }), picked);
}

describe('Your standards', () => {
  it('names each standard, the agents that load it, and its file and size', async () => {
    renderPane();
    expect(await screen.findByRole('heading', { name: 'Coding standards' })).toBeVisible();
    expect(within(rowOf('Coding standards')).getByText('Build, Review, Debug and PR review load it at every start.')).toBeVisible();
    expect(within(rowOf('Coding standards')).getByText('_coding.md · 14 bytes')).toBeVisible();
    expect(within(rowOf('Writing register')).getByText('Every agent loads it at every start.')).toBeVisible();
    for (const name of ['Edit', 'Re-import', 'Clear']) {
      expect(within(rowOf('Writing register')).getByRole('button', { name })).toBeEnabled();
    }
    const review = rowOf('Review rules');
    expect(within(review).getByText('None. Agents follow their skills only.')).toBeVisible();
    expect(within(review).getAllByRole('button').map((button) => button.textContent)).toEqual(['Import a file']);
  });

  it('names text typed in Cowork, and an edit made outside Cowork before any version', async () => {
    rows = [standard('coding', 'One.', { source_name: 'edited' }), standard('writing', 'Two.', { source_name: null }), standard('review')];
    renderPane();
    expect(await screen.findByText('Edited in Cowork · 4 bytes')).toBeVisible();
    expect(screen.getByText('Edited outside Cowork · 4 bytes')).toBeVisible();
  });

  it('saves a file imported into an empty standard under its name, at once', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockImplementation(async (kind, change) => ({ kind: 'saved', standard: standard(kind, change.text, { source_name: change.source_name }) }));
    renderPane();
    await screen.findByRole('heading', { name: 'Review rules' });
    await importFile(user, 'Import a file', 'Review rules', file('_review.md', 'Check the tests.'));
    expect(saveStandard).toHaveBeenCalledWith('review', { text: 'Check the tests.', source_name: '_review.md' });
    expect(await within(rowOf('Review rules')).findByText('_review.md · 16 bytes')).toBeVisible();
  });

  it('refuses a file over the bound under its row, with its size and the bound', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockResolvedValue({ kind: 'too_large', bytes: 49657, limit: 48000 });
    renderPane();
    await screen.findByRole('heading', { name: 'Review rules' });
    await importFile(user, 'Import a file', 'Review rules', file('big.md', 'x'));
    expect(await within(rowOf('Review rules')).findByRole('alert')).toHaveTextContent(
      'This file is 49,657 bytes. Agents load at most 48,000. Shorten it, or split it across Coding standards and Review rules.');
    expect(within(rowOf('Review rules')).getByText('None. Agents follow their skills only.')).toBeVisible();
  });

  it('shows a re-imported file beside the text agents load now, and saves only on Save', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockImplementation(async (kind, change) => ({ kind: 'saved', standard: standard(kind, change.text, { source_name: change.source_name }) }));
    renderPane();
    await screen.findByRole('heading', { name: 'Coding standards' });
    await importFile(user, 'Re-import', 'Coding standards', file('_coding-standards.md', 'Run every test.'));
    const dialog = await screen.findByRole('dialog', { name: 'Re-import Coding standards' });
    expect(within(dialog).getByTestId('diff')).toHaveTextContent('What agents load now: Run the tests. | _coding-standards.md: Run every test.');
    expect(saveStandard).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saveStandard).not.toHaveBeenCalled();

    await importFile(user, 'Re-import', 'Coding standards', file('_coding-standards.md', 'Run every test.'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect(saveStandard).toHaveBeenCalledWith('coding', { text: 'Run every test.', source_name: '_coding-standards.md' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(rowOf('Coding standards')).getByText('_coding-standards.md · 15 bytes')).toBeVisible();
  });

  it('saves an edit as typed text, and keeps the dialog open on a refusal', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockRejectedValueOnce(new StandardsRequestRefused(409, 'memory_publication_pending'));
    renderPane();
    await screen.findByRole('heading', { name: 'Writing register' });
    await user.click(within(rowOf('Writing register')).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Writing register' });
    const editor = within(dialog).getByRole('textbox', { name: 'Writing register' });
    await user.type(editor, ' Keep articles.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(saveStandard).toHaveBeenCalledWith('writing', { text: 'Use full sentences. Keep articles.', source_name: null });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Cowork is still publishing an earlier change. Try again in a moment.');

    vi.mocked(saveStandard).mockImplementationOnce(async (kind, change) => ({ kind: 'saved', standard: standard(kind, change.text, { source_name: 'edited' }) }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(rowOf('Writing register')).getByText('Edited in Cowork · 34 bytes')).toBeVisible();
  });

  it('clears a standard only after the confirm', async () => {
    const user = userEvent.setup();
    vi.mocked(clearStandard).mockResolvedValue(standard('coding', '', { version: 2, source_name: 'edited' }));
    renderPane();
    await screen.findByRole('heading', { name: 'Coding standards' });
    await user.click(within(rowOf('Coding standards')).getByRole('button', { name: 'Clear' }));
    const confirm = await screen.findByRole('dialog', { name: 'Clear Coding standards?' });
    expect(clearStandard).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Clear' }));
    expect(clearStandard).toHaveBeenCalledWith('coding');
    expect(await within(rowOf('Coding standards')).findByText('None. Agents follow their skills only.')).toBeVisible();
  });

  it('says when the file on disk is over the bound', async () => {
    rows = [standard('coding', 'Within.', { over_cap_on_disk: true }), standard('writing'), standard('review')];
    renderPane();
    expect(await within(await waitFor(() => rowOf('Coding standards'))).findByRole('status')).toHaveTextContent(
      'The file on disk is over the size agents load, so they load its newest version that fits.');
  });

  it('offers Retry when the standards can’t be read', async () => {
    const user = userEvent.setup();
    vi.mocked(listStandards).mockRejectedValueOnce(new Error('offline'));
    renderPane();
    expect(await screen.findByText('Couldn’t load your standards.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Coding standards' })).toBeVisible();
  });
});

describe('What agents learn', () => {
  it('shows Memory mode with the chosen mode’s hint and Claude Code’s own memory', async () => {
    const user = userEvent.setup();
    const { onMemoryModeChange } = renderPane({ memoryMode: 'off' });
    const control = screen.getByRole('group', { name: 'Save what agents learn' });
    expect(within(control).getByRole('button', { name: 'Disable long-term memory updates.' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Disable long-term memory updates.', { selector: 'p' })).toBeVisible();
    expect(screen.getByText('Claude Code also keeps its own auto memory. Turn that off with /memory in Claude Code.')).toBeVisible();
    await user.click(within(control).getByRole('button', { name: 'Copilot asks you to review each proposed memory change.' }));
    expect(onMemoryModeChange).toHaveBeenCalledWith('copilot');
  });

  it('keeps Autopilot and Copilot off until the sidecar takes rule cards', () => {
    renderPane({ canEnableMemory: false });
    const [autopilot, copilot, off] = within(screen.getByRole('group', { name: 'Save what agents learn' })).getAllByRole('button');
    expect(autopilot).toBeDisabled();
    expect(copilot).toBeDisabled();
    expect(off).toBeEnabled();
  });
});

describe('Claude Code memory folder', () => {
  it('chooses and clears the default folder', async () => {
    const user = userEvent.setup();
    vi.mocked(host.pickCodeFolder).mockResolvedValue({ ok: true, path: '/Users/me/memory' });
    vi.mocked(setMemoryFolder).mockResolvedValue({ default: '/Users/me/memory', project: null, effective: '/Users/me/memory' });
    vi.mocked(clearMemoryFolder).mockResolvedValue(FOLDERS);
    renderPane();
    const row = await waitFor(() => rowOf('Claude Code memory folder'));
    expect(await within(row).findByText('Each repository’s own')).toBeVisible();
    expect(within(row).getByRole('button', { name: 'Clear' })).toBeDisabled();

    await user.click(within(row).getByRole('button', { name: 'Choose' }));
    expect(host.pickCodeFolder).toHaveBeenCalledWith({ title: 'Choose Claude Code’s memory folder' });
    expect(setMemoryFolder).toHaveBeenCalledWith({ path: '/Users/me/memory', project_id: null });
    expect(await within(row).findByText('/Users/me/memory')).toBeVisible();

    await user.click(within(row).getByRole('button', { name: 'Clear' }));
    expect(clearMemoryFolder).toHaveBeenCalledWith(null);
    expect(await within(row).findByText('Each repository’s own')).toBeVisible();
  });

  it('changes nothing when the folder dialog is cancelled', async () => {
    const user = userEvent.setup();
    vi.mocked(host.pickCodeFolder).mockResolvedValue({ ok: false, cancelled: true });
    renderPane();
    const row = await waitFor(() => rowOf('Claude Code memory folder'));
    await within(row).findByText('Each repository’s own');
    await user.click(within(row).getByRole('button', { name: 'Choose' }));
    expect(setMemoryFolder).not.toHaveBeenCalled();
    expect(within(row).queryByRole('alert')).toBeNull();
  });
});
