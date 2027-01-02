import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MemoryFolders, Standard, StandardKind } from '../../../../shared/factory-contract';
import type { FactoryAsk } from '../asks/types';
import { ask, snapshot } from '../inbox/inboxFixtures';
import type { FactoryInbox } from '../inbox/useFactoryInbox';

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
  host: { isMac: () => false, getApiOrigin: () => 'http://127.0.0.1:26866', pickCodeFolder: vi.fn() },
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
import { FactoryStandardsPane, type MemoryMode, type MemoryModeHints } from './FactoryStandardsPane';
import {
  clearMemoryFolder, clearStandard, listStandards, readMemoryFolders, saveStandard, setMemoryFolder, StandardsRequestRefused,
} from './standardsApi';

/* A standard as the sidecar lists it: an imported file's text, or none. */
function standard(kind: StandardKind, text = '', fields: Partial<Standard> = {}): Standard {
  return {
    kind, text, bytes: new TextEncoder().encode(text).length, source: text ? 'imported' : null,
    source_name: text ? '_' + kind + '.md' : null, version: text ? 1 : null, updated_at: null,
    over_cap_on_disk: false, unreadable_on_disk: false, ...fields,
  };
}

/* What a save in Cowork answers: the text the user typed. */
function typed(kind: StandardKind, text: string): Standard {
  return standard(kind, text, { source: 'edited', source_name: null });
}

const FOLDERS: MemoryFolders = { default: null, project: null, effective: null };
let rows: Standard[];

beforeEach(() => {
  vi.clearAllMocks();
  rows = [standard('coding', 'Run the tests.'), standard('writing', 'Use full sentences.'), standard('review')];
  vi.mocked(listStandards).mockImplementation(async () => rows);
  vi.mocked(readMemoryFolders).mockResolvedValue(FOLDERS);
});

type PaneInbox = Pick<FactoryInbox, 'asks' | 'answer' | 'load'>;

/* The two hint sets Settings gives a Factory sidecar (memoryModeHints in
   SettingsView.jsx): one that reports autopilot_saves, and one that holds
   every proposal for review. */
const SAVES: MemoryModeHints = {
  autopilot: 'memory.mode.factoryAutopilotHint', copilot: 'memory.mode.factoryCopilotHint', off: 'memory.mode.factoryOffHint',
};
const HELD: MemoryModeHints = {
  autopilot: 'memory.mode.factoryHeldAutopilotHint', copilot: 'memory.mode.factoryHeldCopilotHint', off: 'memory.mode.offHint',
};

function renderPane({ memoryMode = 'off' as MemoryMode, hints = HELD, canEnableMemory = true, memoryStatus = undefined as ReactNode,
  inbox = undefined as PaneInbox | undefined } = {}) {
  const onMemoryModeChange = vi.fn();
  const pane = (next: PaneInbox | undefined) => (
    <FactoryStandardsPane memoryMode={memoryMode} hints={hints} canEnableMemory={canEnableMemory} onMemoryModeChange={onMemoryModeChange}
      memoryStatus={memoryStatus} inbox={next} />
  );
  const view = render(pane(inbox));
  return { onMemoryModeChange, rerender: (next: PaneInbox | undefined) => view.rerender(pane(next)) };
}

function rowOf(name: string): HTMLElement {
  return screen.getByRole('heading', { name }).closest('.factory-standards__row') as HTMLElement;
}

function file(name: string, text: BlobPart): File {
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
    for (const name of ['Edit Writing register', 'Re-import Writing register', 'More for Writing register']) {
      expect(within(rowOf('Writing register')).getByRole('button', { name })).toBeEnabled();
    }
    const review = rowOf('Review rules');
    expect(within(review).getByText('None of your own.')).toBeVisible();
    expect(within(review).getAllByRole('button').map((button) => button.textContent)).toEqual(['Edit', 'Import a file']);
    expect(within(review).getByRole('button', { name: 'Edit Review rules' })).toBeEnabled();
    expect(within(review).getByRole('button', { name: 'Import a file into Review rules' })).toBeEnabled();
  });

  it("says under each standard whether agents load the user's copy or a team source's", async () => {
    /* Agents load nothing from whitespace, so a team source's copy gets through. */
    rows = [standard('coding', 'Run the tests.'), typed('writing', ' \n\t'), standard('review')];
    renderPane();
    await screen.findByRole('heading', { name: 'Coding standards' });
    const own = 'Agents in every Project load this copy, even where a team source has its own.';
    const team = 'Agents load a team source’s copy in a Project that switches one on.';
    expect(within(rowOf('Coding standards')).getByText(own)).toBeVisible();
    expect(within(rowOf('Coding standards')).queryByText(team)).toBeNull();
    for (const name of ['Writing register', 'Review rules']) {
      expect(within(rowOf(name)).getByText(team)).toBeVisible();
      expect(within(rowOf(name)).queryByText(own)).toBeNull();
    }
  });

  it('names where each version came from, by its source and never by a file name alone', async () => {
    rows = [
      typed('coding', 'One.'),
      standard('writing', 'Two.', { source: 'outside', source_name: null }),
      /* A file may be named "edited"; it still reads as an imported file. */
      standard('review', 'x', { source_name: 'edited' }),
    ];
    renderPane();
    expect(await screen.findByText('Edited in Cowork · 4 bytes')).toBeVisible();
    expect(screen.getByText('Edited outside Cowork · 4 bytes')).toBeVisible();
    expect(within(rowOf('Review rules')).getByText('edited · 1 byte')).toBeVisible();
  });

  it('cuts a long file name inside its column and keeps the whole line in its title', async () => {
    const name = 'engineering-coding-standards-for-every-repository-we-own.md';
    rows = [standard('coding', 'Run the tests.', { source_name: name }), standard('writing'), standard('review')];
    renderPane();
    const line = await within(await waitFor(() => rowOf('Coding standards'))).findByText(name + ' · 14 bytes');
    expect(line).toHaveClass('truncate', 'min-w-0');
    expect(line).toHaveAttribute('title', name + ' · 14 bytes');
  });

  it('shows a standard that holds only whitespace as empty, as agents load nothing from it', async () => {
    rows = [typed('coding', ' \n\t\u3000'), standard('writing'), standard('review')];
    renderPane();
    const coding = await waitFor(() => rowOf('Coding standards'));
    expect(within(coding).getByText('None of your own.')).toBeVisible();
    expect(within(coding).getAllByRole('button').map((button) => button.textContent)).toEqual(['Edit', 'Import a file']);
  });

  it('saves a file imported into an empty standard under its name, at once', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockImplementation(async (kind, change) => ({ kind: 'saved', standard: standard(kind, change.text, { source_name: change.source_name }) }));
    renderPane();
    await screen.findByRole('heading', { name: 'Review rules' });
    await importFile(user, 'Import a file into Review rules', 'Review rules', file('_review.md', 'Check the tests.'));
    expect(saveStandard).toHaveBeenCalledWith('review', { text: 'Check the tests.', source_name: '_review.md' });
    expect(await within(rowOf('Review rules')).findByText('_review.md · 16 bytes')).toBeVisible();
  });

  it('opens Edit on an empty standard with no text, and saves what the user typed', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockImplementation(async (kind, change) => ({ kind: 'saved', standard: typed(kind, change.text) }));
    renderPane();
    await screen.findByRole('heading', { name: 'Review rules' });
    await user.click(within(rowOf('Review rules')).getByRole('button', { name: 'Edit Review rules' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Review rules' });
    const editor = within(dialog).getByRole('textbox', { name: 'Review rules' });
    expect(editor).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.type(editor, 'Check the tests.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(saveStandard).toHaveBeenCalledWith('review', { text: 'Check the tests.', source_name: null });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(rowOf('Review rules')).getByText('Edited in Cowork · 16 bytes')).toBeVisible();
  });

  it('refuses a file over the bound under its row before any save, with its size and the bound', async () => {
    const user = userEvent.setup();
    renderPane();
    await screen.findByRole('heading', { name: 'Review rules' });
    await importFile(user, 'Import a file into Review rules', 'Review rules', file('big.md', 'x'.repeat(96_001)));
    expect(await within(rowOf('Review rules')).findByRole('alert')).toHaveTextContent(
      'This file is 96,001 bytes. Agents load at most 96,000. Shorten it, or split it across Coding standards and Review rules.');
    expect(saveStandard).not.toHaveBeenCalled();
    expect(within(rowOf('Review rules')).getByText('None of your own.')).toBeVisible();
  });

  it('refuses a re-imported file over the bound under its row, before the diff opens', async () => {
    const user = userEvent.setup();
    renderPane();
    await screen.findByRole('heading', { name: 'Coding standards' });
    /* Three bytes a character: 32,001 of them are 96,003 bytes. */
    await importFile(user, 'Re-import Coding standards', 'Coding standards', file('wide.md', '\u3042'.repeat(32_001)));
    expect(await within(rowOf('Coding standards')).findByRole('alert')).toHaveTextContent('This file is 96,003 bytes.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saveStandard).not.toHaveBeenCalled();
  });

  it('shows the sidecar’s own 413 under the row', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockResolvedValue({ kind: 'too_large', bytes: 97657, limit: 96000 });
    renderPane();
    await screen.findByRole('heading', { name: 'Review rules' });
    await importFile(user, 'Import a file into Review rules', 'Review rules', file('big.md', 'x'));
    expect(await within(rowOf('Review rules')).findByRole('alert')).toHaveTextContent(
      'This file is 97,657 bytes. Agents load at most 96,000. Shorten it, or split it across Coding standards and Review rules.');
    expect(within(rowOf('Review rules')).getByText('None of your own.')).toBeVisible();
  });

  it('refuses a file that isn’t UTF-8 text, and changes nothing', async () => {
    const user = userEvent.setup();
    renderPane();
    await screen.findByRole('heading', { name: 'Review rules' });
    /* "Café" in Windows-1252: 0xE9 starts no UTF-8 sequence. */
    await importFile(user, 'Import a file into Review rules', 'Review rules', file('latin.md', new Uint8Array([0x43, 0x61, 0x66, 0xe9])));
    expect(await within(rowOf('Review rules')).findByRole('alert')).toHaveTextContent(
      'This file isn’t UTF-8 text. Save it as UTF-8, then import it again.');
    expect(saveStandard).not.toHaveBeenCalled();
  });

  it('changes nothing for a file that holds no text', async () => {
    const user = userEvent.setup();
    renderPane();
    await screen.findByRole('heading', { name: 'Coding standards' });
    await importFile(user, 'Re-import Coding standards', 'Coding standards', file('blank.md', '\n  \n'));
    expect(await within(rowOf('Coding standards')).findByRole('status')).toHaveTextContent('This file holds no text, so nothing changed.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saveStandard).not.toHaveBeenCalled();
    expect(within(rowOf('Coding standards')).getByText('_coding.md · 14 bytes')).toBeVisible();
  });

  it('says to remove what blocks Cowork’s standards folder when a save finds it unusable', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockRejectedValue(new StandardsRequestRefused(409, 'standards_folder_unusable'));
    renderPane();
    await screen.findByRole('heading', { name: 'Review rules' });
    await importFile(user, 'Import a file into Review rules', 'Review rules', file('_review.md', 'Check the tests.'));
    expect(await within(rowOf('Review rules')).findByRole('alert')).toHaveTextContent(
      'Cowork’s standards folder is a link or not a folder. Remove it, then save again.');
  });

  it('shows a re-imported file beside the text agents load now, and saves only on Save', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockImplementation(async (kind, change) => ({ kind: 'saved', standard: standard(kind, change.text, { source_name: change.source_name }) }));
    renderPane();
    await screen.findByRole('heading', { name: 'Coding standards' });
    await importFile(user, 'Re-import Coding standards', 'Coding standards', file('_coding-standards.md', 'Run every test.'));
    const dialog = await screen.findByRole('dialog', { name: 'Re-import Coding standards' });
    expect(within(dialog).getByTestId('diff')).toHaveTextContent('What agents load now: Run the tests. | _coding-standards.md: Run every test.');
    expect(saveStandard).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saveStandard).not.toHaveBeenCalled();

    await importFile(user, 'Re-import Coding standards', 'Coding standards', file('_coding-standards.md', 'Run every test.'));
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
    await user.click(within(rowOf('Writing register')).getByRole('button', { name: 'Edit Writing register' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Writing register' });
    const editor = within(dialog).getByRole('textbox', { name: 'Writing register' });
    await user.type(editor, ' Keep articles.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(saveStandard).toHaveBeenCalledWith('writing', { text: 'Use full sentences. Keep articles.', source_name: null });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Cowork is still publishing an earlier change. Try again in a moment.');

    vi.mocked(saveStandard).mockImplementationOnce(async (kind, change) => ({ kind: 'saved', standard: typed(kind, change.text) }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(rowOf('Writing register')).getByText('Edited in Cowork · 34 bytes')).toBeVisible();
  });

  it('says in the ⋯ menu that Clear waits while a file saves', async () => {
    const user = userEvent.setup();
    vi.mocked(saveStandard).mockReturnValueOnce(new Promise(() => {}));
    renderPane();
    await screen.findByRole('heading', { name: 'Review rules' });
    await importFile(user, 'Import a file into Review rules', 'Review rules', file('review.md', 'Read the diff.'));
    const more = within(rowOf('Coding standards')).getByRole('button', { name: 'More for Coding standards' });
    await waitFor(() => expect(within(rowOf('Coding standards')).getByRole('button', { name: 'Edit Coding standards' })).toBeDisabled());
    await user.click(more);
    const item = await screen.findByRole('menuitem', { name: /^Clear/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('ClearWaits for the last action to finish.');
  });

  it('clears a standard only after the confirm', async () => {
    const user = userEvent.setup();
    vi.mocked(clearStandard).mockResolvedValue(standard('coding', '', { version: 2, source: 'edited' }));
    renderPane();
    await screen.findByRole('heading', { name: 'Coding standards' });
    await user.click(within(rowOf('Coding standards')).getByRole('button', { name: 'More for Coding standards' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Clear' }));
    const confirm = await screen.findByRole('dialog', { name: 'Clear Coding standards?' });
    expect(confirm).toHaveTextContent('Agents stop loading it at their next start, and load a team source’s copy where their Project switches one on. Its earlier versions stay in its history.');
    expect(clearStandard).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Clear' }));
    expect(clearStandard).toHaveBeenCalledWith('coding');
    expect(await within(rowOf('Coding standards')).findByText('None of your own.')).toBeVisible();
    expect(within(rowOf('Coding standards')).getByText('Agents load a team source’s copy in a Project that switches one on.')).toBeVisible();
  });

  it('says when the file on disk is over the bound', async () => {
    rows = [standard('coding', 'Within.', { over_cap_on_disk: true }), standard('writing'), standard('review')];
    renderPane();
    expect(await within(await waitFor(() => rowOf('Coding standards'))).findByRole('status')).toHaveTextContent(
      'The file on disk is over the size agents load, so they load its newest version that fits.');
  });

  it('says when the file on disk is a link or not a regular file', async () => {
    rows = [standard('coding', 'Saved.', { unreadable_on_disk: true }), standard('writing'), standard('review')];
    renderPane();
    expect(await within(await waitFor(() => rowOf('Coding standards'))).findByRole('status')).toHaveTextContent(
      'The file in Cowork’s standards folder is a link or not a regular file, so agents load the last version saved here. Saving replaces it.');
  });

  it('saves the unchanged text from Edit when the file on disk is a link, as the row’s notice says', async () => {
    const user = userEvent.setup();
    rows = [standard('coding', 'Saved.', { unreadable_on_disk: true }), standard('writing'), standard('review')];
    vi.mocked(saveStandard).mockImplementation(async (kind, change) => ({ kind: 'saved', standard: typed(kind, change.text) }));
    renderPane();
    const coding = await waitFor(() => rowOf('Coding standards'));
    expect(await within(coding).findByRole('status')).toHaveTextContent('Saving replaces it.');
    await user.click(within(coding).getByRole('button', { name: 'Edit Coding standards' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Coding standards' });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(saveStandard).toHaveBeenCalledExactlyOnceWith('coding', { text: 'Saved.', source_name: null });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(rowOf('Coding standards')).queryByRole('status')).toBeNull();
    expect(within(rowOf('Coding standards')).getByText('Edited in Cowork · 6 bytes')).toBeVisible();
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

describe('a standard changed outside Cowork', () => {
  function standardsCard(slot: StandardKind, fields: Partial<FactoryAsk> = {}): FactoryAsk {
    return ask('std-' + slot, {
      kind: 'memory_change', storeEpoch: 1, memory_change: {
        slot, scope: 'standards', external_version_id: '5', diff: '', initial_snapshot: false,
      }, ...fields,
    });
  }

  function paneInbox(asks: FactoryAsk[]): PaneInbox {
    return {
      asks, answer: vi.fn<PaneInbox['answer']>(async () => undefined),
      load: { snapshot: snapshot({ epoch: 1 }), loading: false, failed: false, stale: false, live: true, syncedAt: null, retry: vi.fn() },
    };
  }

  it('shows its Keep or Revert card under its own row, and only there', async () => {
    const user = userEvent.setup();
    rows = [standard('coding', 'Planted.', { source: 'outside', source_name: null }), standard('writing', 'Use full sentences.'), standard('review')];
    const slotCard = ask('rules-1', { kind: 'memory_change', storeEpoch: 1, memory_change: {
      slot: 'rules', scope: 'project', external_version_id: '2', diff: '', initial_snapshot: false,
    } });
    const inbox = paneInbox([standardsCard('coding'), standardsCard('writing', { ask_id: 'old', storeEpoch: 0 }), slotCard]);
    renderPane({ inbox });

    const coding = await waitFor(() => rowOf('Coding standards'));
    expect(within(coding).getByText('Edited outside Cowork · 8 bytes')).toBeVisible();
    const card = within(coding).getByRole('heading', { name: 'Your coding standards changed outside Cowork' });
    expect(card.closest('.factory-standards__notice')?.parentElement).toBe(coding);
    expect(within(rowOf('Writing register')).queryByRole('heading', { name: /changed outside Cowork/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Your rules changed outside Cowork' })).toBeNull();
    expect(screen.getAllByRole('heading', { name: /changed outside Cowork/ })).toHaveLength(1);

    await user.click(within(coding).getByRole('button', { name: 'Keep' }));
    expect(inbox.answer).toHaveBeenCalledWith('std-coding', { decision: 'keep', external_version_id: '5' });
  });

  it('reads the standards again once a card closes, so the row shows what agents load', async () => {
    rows = [standard('coding', 'Planted.', { source: 'outside', source_name: null }), standard('writing'), standard('review')];
    const { rerender } = renderPane({ inbox: paneInbox([standardsCard('coding')]) });
    expect(await screen.findByText('Edited outside Cowork · 8 bytes')).toBeVisible();
    expect(listStandards).toHaveBeenCalledTimes(1);

    /* Revert restored the imported file's text. */
    rows = [standard('coding', 'Run the tests.'), standard('writing'), standard('review')];
    rerender(paneInbox([]));
    expect(await within(rowOf('Coding standards')).findByText('_coding.md · 14 bytes')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Your coding standards changed outside Cowork' })).toBeNull();
    expect(listStandards).toHaveBeenCalledTimes(2);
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
    await user.click(within(control).getByRole('button', { name: 'Each proposed memory change waits for your review.' }));
    expect(onMemoryModeChange).toHaveBeenCalledWith('copilot');
  });

  /* Settings picks the set by the sidecar's autopilot_saves, so the pane
     promises Autopilot's own saves only to a sidecar that makes them. */
  it.each([
    ['saves under Autopilot', SAVES, [
      'Lessons and repository facts save on their own, each with its source. Rules wait for you.',
      'Every lesson, repository fact and rule waits on a card for you.',
      'Agents read what is saved and save nothing new.',
    ]],
    ['holds every proposal for review', HELD, [
      'Proposed rules and lessons wait for your review.',
      'Each proposed memory change waits for your review.',
      'Disable long-term memory updates.',
    ]],
  ] as const)('shows the hints Settings gives a sidecar that %s', (_label, hints, [autopilot, copilot, off]) => {
    renderPane({ memoryMode: 'autopilot', hints });
    const control = screen.getByRole('group', { name: 'Save what agents learn' });
    expect(within(control).getAllByRole('button').map((button) => button.getAttribute('title'))).toEqual([autopilot, copilot, off]);
    expect(screen.getByText(autopilot, { selector: 'p' })).toBeVisible();
  });

  it('shows the save status beside the control, outside the row’s heading', () => {
    renderPane({ memoryStatus: <span>Saved</span> });
    const heading = screen.getByRole('heading', { level: 4, name: 'Save what agents learn' });
    const status = screen.getByText('Saved');
    expect(heading).not.toContainElement(status);
    expect(status.parentElement).toContainElement(screen.getByRole('group', { name: 'Save what agents learn' }));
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
  it('heads its own card, as the other two cards are headed', async () => {
    renderPane();
    expect(await screen.findByRole('heading', { level: 3, name: 'Claude Code memory folder' })).toBeVisible();
  });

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

  it.each([
    ['memory_folder_private', 'Pick a folder outside Cowork’s own data.'],
    ['memory_folder_overlaps_code', 'Pick a folder outside your repositories and your agents’ settings, since agents save memory files there without asking.'],
    ['memory_folder_overlaps_library', 'Pick a folder outside each Project’s Library folder, since Cowork lists the memory files agents save there as the Project’s pages.'],
    ['invalid_argument', 'Pick a folder on this computer.'],
  ])('says why the sidecar refused the folder (%s), and keeps the folder shown', async (detail, message) => {
    const user = userEvent.setup();
    vi.mocked(readMemoryFolders).mockResolvedValue({ default: '/Users/me/notes', project: null, effective: '/Users/me/notes' });
    vi.mocked(host.pickCodeFolder).mockResolvedValue({ ok: true, path: '/Users/me/code' });
    vi.mocked(setMemoryFolder).mockRejectedValue(new StandardsRequestRefused(422, detail));
    renderPane();
    const row = await waitFor(() => rowOf('Claude Code memory folder'));
    await within(row).findByText('/Users/me/notes');
    await user.click(within(row).getByRole('button', { name: 'Choose' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent(message);
    expect(within(row).getByText('/Users/me/notes')).toBeVisible();
  });

  it('says the folder didn’t change when a save fails for any other reason', async () => {
    const user = userEvent.setup();
    vi.mocked(readMemoryFolders).mockResolvedValue({ default: '/Users/me/notes', project: null, effective: '/Users/me/notes' });
    vi.mocked(clearMemoryFolder).mockRejectedValue(new StandardsRequestRefused(503, null));
    renderPane();
    const row = await waitFor(() => rowOf('Claude Code memory folder'));
    await within(row).findByText('/Users/me/notes');
    await user.click(within(row).getByRole('button', { name: 'Clear' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent('Couldn’t change the folder. Try again.');
  });
});
