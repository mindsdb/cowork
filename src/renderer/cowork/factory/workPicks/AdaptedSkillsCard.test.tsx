import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoworkSkill, SkillAdaptation } from '../../lib/skillsStore';

const store = vi.hoisted(() => ({ skills: [] as CoworkSkill[] }));
const writes = vi.hoisted(() => ({ keepMine: vi.fn(), reset: vi.fn(), update: vi.fn() }));
const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn(() => true), supportsEngine: vi.fn(() => true), launch: vi.fn() }));

vi.mock('../../lib/skillsStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/skillsStore')>(),
  useSkills: () => ({ skills: store.skills, catalogueStatus: 'loaded', reload: vi.fn(), canShare: false }),
  keepMySkillAndSync: writes.keepMine,
  resetSkillAndSync: writes.reset,
}));
vi.mock('../../api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../api')>(),
  fetchSkillUpdate: writes.update,
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('./api', async (importOriginal) => ({
  ...await importOriginal<typeof import('./api')>(),
  listKindPicks: vi.fn(async () => []),
}));
vi.mock('../../code/api', () => ({ codingApi: { models: async () => ({ items: [] }) } }));

import { AdaptedSkillsCard, hunksOnly } from './AdaptedSkillsCard';
import { FactoryKindsPane } from './FactoryKindsPane';

const PATCH = [
  '--- a/SKILL.md',
  '+++ b/SKILL.md',
  '@@ -1,2 +1,2 @@',
  ' ## Steps',
  '-Run the tests once.',
  '+Run the tests twice.',
  '',
].join('\n');

function adapted(label: string, adaptation: Omit<SkillAdaptation, 'adaptedFrom' | 'current'>): CoworkSkill {
  return { label, declarative: 'Mine.', adaptation: { adaptedFrom: 'v1', current: 'v2', ...adaptation } };
}

const smallFix = adapted('small-fix', { form: 'copy', state: 'update_available' });
const kickoff = adapted('kickoff-ticket', { form: 'thin', state: 'source_changed' });
const debug = adapted('debug', { form: 'thin', state: 'up_to_date' });
const review = adapted('review-own-pr', { form: 'copy', state: 'up_to_date' });
const plain: CoworkSkill = { label: 'weekly-status', declarative: 'Report.' };

function row(name: string) {
  return within(screen.getByRole('listitem', { name }));
}

beforeEach(() => {
  vi.clearAllMocks();
  store.skills = [smallFix, kickoff, debug, review, plain];
  writes.keepMine.mockResolvedValue({});
  writes.reset.mockResolvedValue({});
  writes.update.mockResolvedValue({ diff: PATCH, current: '## Steps\nRun the tests twice.' });
});

describe('Your copies in Kinds of work', () => {
  it('sits under the kinds table and lists every adapted skill whatever project is picked', async () => {
    render(<FactoryKindsPane projects={[{ id: 'alpha', name: 'Alpha' }]} initialProjectId="alpha" models={[]} onOpenSkills={vi.fn()} />);
    const card = await screen.findByRole('region', { name: 'Your copies' });
    const table = await screen.findByRole('table', { name: 'Kinds of work' });
    expect(table.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).getAllByRole('listitem').map((item) => item.getAttribute('aria-label')))
      .toEqual(['small-fix', 'kickoff-ticket', 'debug', 'review-own-pr']);
  });

  it('lists the copies that need a decision first, then by name within each state', () => {
    store.skills = [review, debug, kickoff, plain, smallFix];
    render(<AdaptedSkillsCard />);
    expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-label')))
      .toEqual(['small-fix', 'kickoff-ticket', 'debug', 'review-own-pr']);
  });

  it('shows each state with its line and controls', () => {
    render(<AdaptedSkillsCard />);

    const update = row('small-fix');
    expect(update.getByRole('heading', { name: 'small-fix Update available' })).toBeInTheDocument();
    expect(update.getByText('Your full copy. The built-in changed since you copied it.')).toBeInTheDocument();
    expect(update.getByRole('button', { name: 'Review the update' })).toBeInTheDocument();
    expect(update.getByRole('button', { name: 'Keep mine' })).toBeInTheDocument();
    expect(update.queryByText('up to date')).toBeNull();

    const changed = row('kickoff-ticket');
    expect(changed.getByText('The built-in changed. Yours follows it, so the change already applies.')).toBeInTheDocument();
    expect(changed.getByRole('button', { name: 'Got it' })).toBeInTheDocument();
    expect(changed.queryByText('Update available')).toBeNull();
    expect(changed.queryByRole('button', { name: 'Keep mine' })).toBeNull();

    const thin = row('debug');
    expect(thin.getByText('Follows the built-in, with your changes.')).toBeInTheDocument();
    expect(thin.getByText('up to date')).toBeInTheDocument();
    expect(row('review-own-pr').getByText('Your full copy of the built-in.')).toBeInTheDocument();
    expect(row('review-own-pr').getByText('up to date')).toBeInTheDocument();
    expect(thin.queryAllByRole('button').map((button) => button.textContent)).toEqual(['Reset to the built-in']);

    for (const name of ['small-fix', 'kickoff-ticket', 'debug', 'review-own-pr']) {
      expect(row(name).getByRole('button', { name: 'Reset to the built-in' })).toBeInTheDocument();
    }
    expect(screen.queryByRole('listitem', { name: 'weekly-status' })).toBeNull();
  });

  it('says there are no copies yet', () => {
    store.skills = [plain];
    render(<AdaptedSkillsCard />);
    expect(screen.getByText('No copies yet. Adapt a built-in skill to make one.')).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('keeps the full copy with Keep mine, and the thin one with Got it', async () => {
    const user = userEvent.setup();
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine' }));
    await user.click(row('kickoff-ticket').getByRole('button', { name: 'Got it' }));
    expect(writes.keepMine.mock.calls).toEqual([['small-fix'], ['kickoff-ticket']]);
  });

  it('says so when Keep mine fails', async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValue(new Error('500'));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine' }));
    expect(await row('small-fix').findByRole('alert')).toHaveTextContent('Couldn’t save that change. Try again.');
  });

  it('reviews the update as a diff, and Keep mine there keeps the copy and closes', async () => {
    const user = userEvent.setup();
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update' }));

    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    expect(within(dialog).getByText('The built-in’s changes since you copied it. Your copy stays as it is.')).toBeInTheDocument();
    const diff = await within(dialog).findByRole('table', { name: 'File diff' });
    expect(within(diff).getByText('+Run the tests twice.')).toBeInTheDocument();
    expect(within(diff).getByText('-Run the tests once.')).toBeInTheDocument();
    // The hunks only: the title names the file, so the `---` and `+++` lines stay out.
    expect(within(diff).getByText('@@ -1,2 +1,2 @@')).toBeInTheDocument();
    expect(within(diff).queryByText('--- a/SKILL.md')).toBeNull();
    expect(within(diff).queryByText('+++ b/SKILL.md')).toBeNull();
    // The hunk and its three lines; the diff's final newline draws no empty line.
    expect(within(diff).getAllByRole('row')).toHaveLength(4);
    expect(writes.update).toHaveBeenCalledExactlyOnceWith('small-fix');
    // The footer's Close, beside the header's X.
    expect(within(dialog).getByText('Close', { selector: 'button' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Keep mine' }));
    expect(writes.keepMine).toHaveBeenCalledExactlyOnceWith('small-fix');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps every line from the first hunk on, a line that reads like a file header included', () => {
    expect(hunksOnly('--- a/SKILL.md\n+++ b/SKILL.md\n@@ -1 +1 @@\n--- a rule\n+++ a rule\n')).toBe('@@ -1 +1 @@\n--- a rule\n+++ a rule');
    expect(hunksOnly('no hunks here')).toBe('no hunks here');
  });

  it("shows the built-in's text now when the version copied isn't kept", async () => {
    const user = userEvent.setup();
    writes.update.mockResolvedValue({ diff: null, current: '## Steps\nRun the tests twice.' });
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update' }));

    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    expect(await within(dialog).findByText('The version you copied isn’t kept, so this shows the built-in as it is now.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Run the tests twice\./)).toHaveTextContent('## Steps Run the tests twice.');
    expect(within(dialog).queryByRole('table')).toBeNull();

    await user.click(within(dialog).getByText('Close', { selector: 'button' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes.keepMine).not.toHaveBeenCalled();
  });

  it('asks before Reset, and resets only once confirmed', async () => {
    const user = userEvent.setup();
    render(<AdaptedSkillsCard />);
    await user.click(row('debug').getByRole('button', { name: 'Reset to the built-in' }));

    let confirm = await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' });
    expect(within(confirm).getByText("Your changes to debug go, and the built-in's text comes back.")).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes.reset).not.toHaveBeenCalled();

    await user.click(row('debug').getByRole('button', { name: 'Reset to the built-in' }));
    confirm = await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' });
    await user.click(within(confirm).getByRole('button', { name: 'Reset' }));
    expect(writes.reset).toHaveBeenCalledExactlyOnceWith('debug');
  });
});
