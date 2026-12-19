import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoworkSkill, SkillAdaptation, SkillCatalogueStatus } from '../../lib/skillsStore';

const store = vi.hoisted(() => ({ skills: [] as CoworkSkill[] | null, catalogueStatus: 'loaded' as SkillCatalogueStatus }));
const writes = vi.hoisted(() => ({ keepMine: vi.fn(), reset: vi.fn(), update: vi.fn(), reload: vi.fn(), reloadLayers: vi.fn() }));
const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn(() => true), supportsEngine: vi.fn(() => true), launch: vi.fn() }));
/* The opener the Skills page uses (useOpenFactoryProjectSettingsIfMounted). */
const settings = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock('../../lib/skillsStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/skillsStore')>(),
  useSkills: () => ({ skills: store.skills, catalogueStatus: store.catalogueStatus, reload: writes.reload, canShare: false }),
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
vi.mock('../skills/useSkillLayers', () => ({ useSkillLayers: () => ({ load: { status: 'unavailable' }, reload: writes.reloadLayers }) }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({
  useOpenFactorySkill: () => () => {},
  useOpenFactoryProjectSettingsIfMounted: () => settings.open,
}));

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

const OWN = { canEdit: true, canDelete: true, canDisable: true };
const SAVE_ERROR = 'Couldn’t save that change. Try again.';
const ACCESS_ERROR = 'Reopen these settings in the signed-in Cowork window.';

/* The caller's own version of a Factory built-in, as cowork-server lists it:
   no longer the shipped text, so not a built-in, with its `adaptation`. */
function adapted(label: string, adaptation: Omit<SkillAdaptation, 'adaptedFrom' | 'current'>): CoworkSkill {
  return { label, declarative: 'Mine.', isBuiltin: false, capabilities: OWN, adaptation: { adaptedFrom: 'v1', current: 'v2', ...adaptation } };
}

/* An api.js refusal: responseError sets the HTTP status on the Error, the
   body's code as `code` and the X-MindsHub-Error-Code header's as `header_code`. */
function refused(status: number, codes: { code?: string; header_code?: string } = {}): Error {
  return Object.assign(new Error(`API returned ${status}`), { status, code: null, header_code: null, ...codes });
}

const TEAM_GONE = 'Cowork can’t read this source’s copy. Reconnect it in Project settings.';
const TEAM_BUSY = 'The team’s skill source is changing or can’t be read right now. Try again in a moment.';
const TEAM_NOT_FOUND = 'This team skill is no longer in the Skills Library.';
const OPEN_SETTINGS = 'Open Project settings';

const smallFix = adapted('small-fix', { form: 'copy', state: 'update_available' });
const kickoff = adapted('kickoff-ticket', { form: 'thin', state: 'source_changed' });
const debug = adapted('debug', { form: 'thin', state: 'up_to_date' });
const review = adapted('review-own-pr', { form: 'copy', state: 'up_to_date' });
const plain: CoworkSkill = { label: 'weekly-status', declarative: 'Report.', isBuiltin: false, capabilities: OWN };
/* The desktop's unedited seeded copy of a Factory built-in, as cowork-server
   lists it: changed only through Adapt, so not editable, and adaptable. */
const seeded: CoworkSkill = {
  label: 'feature', declarative: 'Shipped.', isBuiltin: true, canEdit: false,
  capabilities: { canEdit: false, canDelete: true, canDisable: false }, canAdapt: true,
};

function row(name: string) {
  return within(screen.getByRole('listitem', { name }));
}

function card() {
  return screen.getByRole('region', { name: 'Your copies' });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.skills = [smallFix, kickoff, debug, review, plain, seeded];
  store.catalogueStatus = 'loaded';
  writes.keepMine.mockResolvedValue({});
  writes.reset.mockResolvedValue({});
  writes.reload.mockResolvedValue({ ok: true, skills: [] });
  writes.update.mockResolvedValue({ diff: PATCH, current: '## Steps\nRun the tests twice.' });
});

describe('Your copies in Kinds of work', () => {
  it('sits under the kinds table and lists every adapted skill whatever project is picked', async () => {
    render(<FactoryKindsPane projects={[{ id: 'alpha', name: 'Alpha' }]} initialProjectId="alpha" models={[]} onOpenSkills={vi.fn()} />);
    const region = await screen.findByRole('region', { name: 'Your copies' });
    const table = await screen.findByRole('table', { name: 'Kinds of work' });
    expect(table.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(region).getAllByRole('listitem').map((item) => item.getAttribute('aria-label')))
      .toEqual(['small-fix', 'kickoff-ticket', 'debug', 'review-own-pr']);
  });

  it.each([
    ['the For project', 'beta', 'beta'],
    ["the first Project's, with all projects picked", null, 'alpha'],
  ])("opens %s settings at Skills, past Settings, from a team copy's gone-clone sentence", async (_case, initialProjectId, opened) => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(refused(409, { header_code: 'team_skill_unavailable' }));
    render(<FactoryKindsPane projects={[{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }]} initialProjectId={initialProjectId}
      models={[]} onOpenSkills={vi.fn()} />);
    await user.click(await row('small-fix').findByRole('button', { name: 'Keep mine for small-fix' }));
    await user.click(within(await row('small-fix').findByRole('alert')).getByRole('button', { name: OPEN_SETTINGS }));
    expect(settings.open).toHaveBeenCalledExactlyOnceWith(opened, { section: 'skills', showFactory: true });
  });

  it('offers no Open Project settings when there is no Project to open', async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(refused(409, { header_code: 'team_skill_unavailable' }));
    render(<FactoryKindsPane projects={[]} models={[]} onOpenSkills={vi.fn()} />);
    await user.click(await row('small-fix').findByRole('button', { name: 'Keep mine for small-fix' }));
    expect(await row('small-fix').findByRole('alert')).toHaveTextContent(TEAM_GONE);
    expect(screen.queryByRole('button', { name: OPEN_SETTINGS })).toBeNull();
  });

  it("reads the kinds' skill layers again after a Reset, and after Keep mine, but not after a dismissed Reset", async () => {
    const user = userEvent.setup();
    render(<FactoryKindsPane projects={[{ id: 'alpha', name: 'Alpha' }]} initialProjectId="alpha" models={[]} onOpenSkills={vi.fn()} />);
    const resetButton = await screen.findByRole('button', { name: 'Reset to the built-in for debug' });
    await user.click(resetButton);
    await user.click(within(await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' })).getByRole('button', { name: 'Cancel' }));
    expect(writes.reloadLayers).not.toHaveBeenCalled();

    await user.click(resetButton);
    await user.click(within(await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' })).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(writes.reloadLayers).toHaveBeenCalledTimes(1));

    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    await waitFor(() => expect(writes.reloadLayers).toHaveBeenCalledTimes(2));
  });

  it('reads nothing again when a Reset fails', async () => {
    const user = userEvent.setup();
    writes.reset.mockRejectedValue(new Error('boom'));
    render(<AdaptedSkillsCard onChanged={writes.reloadLayers} />);
    await user.click(row('debug').getByRole('button', { name: 'Reset to the built-in for debug' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' })).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(writes.reset).toHaveBeenCalledTimes(1));
    expect(writes.reloadLayers).not.toHaveBeenCalled();
  });

  it('lists the copies that need a decision first, then by name within each state', () => {
    store.skills = [review, debug, kickoff, plain, smallFix];
    render(<AdaptedSkillsCard />);
    expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-label')))
      .toEqual(['small-fix', 'kickoff-ticket', 'debug', 'review-own-pr']);
  });

  it('shows each state with its line and controls, each control named for its copy', () => {
    render(<AdaptedSkillsCard />);

    const update = row('small-fix');
    expect(update.getByRole('heading', { name: 'small-fix Update available' })).toBeInTheDocument();
    expect(update.getByText('Your full copy. The built-in changed since you copied it.')).toBeInTheDocument();
    expect(update.getByRole('button', { name: 'Review the update for small-fix' })).toHaveTextContent('Review the update');
    expect(update.getByRole('button', { name: 'Keep mine for small-fix' })).toHaveTextContent('Keep mine');
    expect(update.queryByText('up to date')).toBeNull();

    const changed = row('kickoff-ticket');
    expect(changed.getByText('The built-in changed. Yours follows it, so the change already applies.')).toBeInTheDocument();
    expect(changed.getByRole('button', { name: 'Got it for kickoff-ticket' })).toHaveTextContent('Got it');
    expect(changed.queryByText('Update available')).toBeNull();
    expect(changed.queryByRole('button', { name: /Keep mine/ })).toBeNull();

    const thin = row('debug');
    expect(thin.getByText('Follows the built-in, with your changes.')).toBeInTheDocument();
    expect(thin.getByText('up to date')).toBeInTheDocument();
    expect(row('review-own-pr').getByText('Your full copy of the built-in.')).toBeInTheDocument();
    expect(row('review-own-pr').getByText('up to date')).toBeInTheDocument();
    // An up-to-date copy has nothing to keep or review.
    for (const name of ['debug', 'review-own-pr']) {
      expect(row(name).queryAllByRole('button').map((button) => button.textContent)).toEqual(['Reset to the built-in']);
    }

    for (const name of ['small-fix', 'kickoff-ticket', 'debug', 'review-own-pr']) {
      expect(row(name).getByRole('button', { name: `Reset to the built-in for ${name}` })).toHaveTextContent('Reset to the built-in');
    }
    // An own skill, and a built-in it can adapt but hasn't, are no copies.
    expect(screen.queryByRole('listitem', { name: 'weekly-status' })).toBeNull();
    expect(screen.queryByRole('listitem', { name: 'feature' })).toBeNull();
  });

  it('says there are no copies yet once the list has loaded', () => {
    store.skills = [plain, seeded];
    render(<AdaptedSkillsCard />);
    expect(within(card()).getByText('No copies yet. Adapt a built-in skill to make one.')).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).toBeNull();
    expect(screen.queryByText('Loading your copies…')).toBeNull();
  });

  it('says it is loading, not that there are no copies, before the list arrives', () => {
    store.skills = null;
    store.catalogueStatus = 'idle';
    render(<AdaptedSkillsCard />);
    expect(within(card()).getByText('Loading your copies…')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('No copies yet. Adapt a built-in skill to make one.')).toBeNull();
  });

  it('says a refresh is loading rather than that a held list has no copies', () => {
    store.skills = [plain, seeded];
    store.catalogueStatus = 'loading';
    render(<AdaptedSkillsCard />);
    expect(within(card()).getByText('Loading your copies…')).toBeInTheDocument();
    expect(screen.queryByText('No copies yet. Adapt a built-in skill to make one.')).toBeNull();
  });

  it('says the list failed and offers Retry, which reads it again', async () => {
    const user = userEvent.setup();
    store.skills = [];
    store.catalogueStatus = 'error';
    render(<AdaptedSkillsCard />);
    expect(within(card()).getByRole('alert')).toHaveTextContent('Couldn’t load your copies.');
    expect(screen.queryByText('No copies yet. Adapt a built-in skill to make one.')).toBeNull();
    await user.click(within(card()).getByRole('button', { name: 'Try again' }));
    expect(writes.reload).toHaveBeenCalledTimes(1);
  });

  it('keeps showing the copies a failed refresh still holds', () => {
    store.catalogueStatus = 'error';
    render(<AdaptedSkillsCard />);
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows no card against a sidecar that offers no adapting', async () => {
    store.skills = [plain, { label: 'pdf', declarative: 'Read PDFs.', isBuiltin: true, capabilities: OWN }];
    const { unmount } = render(<AdaptedSkillsCard />);
    expect(screen.queryByRole('region', { name: 'Your copies' })).toBeNull();
    expect(screen.queryByText('No copies yet. Adapt a built-in skill to make one.')).toBeNull();
    unmount();

    render(<FactoryKindsPane projects={[{ id: 'alpha', name: 'Alpha' }]} initialProjectId="alpha" models={[]} onOpenSkills={vi.fn()} />);
    await screen.findByRole('table', { name: 'Kinds of work' });
    expect(screen.queryByRole('region', { name: 'Your copies' })).toBeNull();
  });

  it('keeps the full copy with Keep mine, and the thin one with Got it, then focuses the row', async () => {
    const user = userEvent.setup();
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    await waitFor(() => expect(document.activeElement).toBe(row('small-fix').getByRole('heading')));
    await user.click(row('kickoff-ticket').getByRole('button', { name: 'Got it for kickoff-ticket' }));
    await waitFor(() => expect(document.activeElement).toBe(row('kickoff-ticket').getByRole('heading')));
    expect(writes.keepMine.mock.calls).toEqual([['small-fix'], ['kickoff-ticket']]);
  });

  it('disables the row while a write runs', async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    writes.keepMine.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));

    for (const button of row('small-fix').getAllByRole('button')) expect(button).toBeDisabled();
    expect(row('kickoff-ticket').getByRole('button', { name: 'Got it for kickoff-ticket' })).toBeEnabled();
    finish({});
    await waitFor(() => expect(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' })).toBeEnabled());
  });

  it('says so when Keep mine or Got it fails on the server', async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValue(refused(500));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    expect(await row('small-fix').findByRole('alert')).toHaveTextContent(SAVE_ERROR);
    await user.click(row('kickoff-ticket').getByRole('button', { name: 'Got it for kickoff-ticket' }));
    expect(await row('kickoff-ticket').findByRole('alert')).toHaveTextContent(SAVE_ERROR);
    expect(writes.reload).not.toHaveBeenCalled();
  });

  it('says to reopen the settings in the signed-in window when a write is refused access', async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValue(refused(403));
    render(<AdaptedSkillsCard />);
    await user.click(row('kickoff-ticket').getByRole('button', { name: 'Got it for kickoff-ticket' }));
    const alert = await row('kickoff-ticket').findByRole('alert');
    expect(alert).toHaveTextContent(ACCESS_ERROR);
    expect(alert).not.toHaveTextContent('Try again');
    expect(writes.reload).not.toHaveBeenCalled();
  });

  it('reads the list again, with no error to retry, when a write finds the copy changed elsewhere', async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(refused(409));
    writes.reset.mockRejectedValueOnce(refused(404));
    render(<AdaptedSkillsCard />);
    await user.click(row('kickoff-ticket').getByRole('button', { name: 'Got it for kickoff-ticket' }));
    await waitFor(() => expect(writes.reload).toHaveBeenCalledExactlyOnceWith({ afterCurrent: true }));

    await user.click(row('debug').getByRole('button', { name: 'Reset to the built-in for debug' }));
    const confirm = await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' });
    await user.click(within(confirm).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(writes.reload).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['the header', { header_code: 'team_skill_unavailable' }],
    ['the body', { code: 'team_skill_unavailable', header_code: 'skill_not_found' }],
  ])("says a team copy's source clone is gone, from %s's code, and still reads the list again on 409", async (_where, codes) => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(refused(409, codes));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    expect(await row('small-fix').findByRole('alert')).toHaveTextContent(TEAM_GONE);
    expect(writes.reload).toHaveBeenCalledExactlyOnceWith({ afterCurrent: true });
  });

  it("offers Open Project settings after a team copy's gone-clone sentence, and it opens them", async () => {
    const user = userEvent.setup();
    const onOpenProjectSettings = vi.fn();
    writes.keepMine.mockRejectedValueOnce(refused(409, { header_code: 'team_skill_unavailable' }));
    render(<AdaptedSkillsCard onOpenProjectSettings={onOpenProjectSettings} />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    const alert = await row('small-fix').findByRole('alert');
    expect(alert).toHaveTextContent(TEAM_GONE);
    await user.click(within(alert).getByRole('button', { name: OPEN_SETTINGS }));
    expect(onOpenProjectSettings).toHaveBeenCalledOnce();
  });

  it.each([
    ['a busy source', refused(503, { header_code: 'team_skill_unavailable' }), TEAM_BUSY],
    ['a team skill no longer in its source', refused(409, { header_code: 'team_skill_not_found' }), TEAM_NOT_FOUND],
  ])('offers no Open Project settings for %s', async (_case, cause, words) => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(cause);
    render(<AdaptedSkillsCard onOpenProjectSettings={vi.fn()} />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    expect(await row('small-fix').findByRole('alert')).toHaveTextContent(words);
    expect(screen.queryByRole('button', { name: OPEN_SETTINGS })).toBeNull();
  });

  it("names the skill in a refusal sentence that takes its name, so no placeholder shows", async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(refused(409, { header_code: 'skill_name_taken' }));
    render(<AdaptedSkillsCard onOpenProjectSettings={vi.fn()} />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    const alert = await row('small-fix').findByRole('alert');
    expect(alert).toHaveTextContent('You already have a skill named small-fix. Rename or delete it to adapt the team’s.');
    expect(alert).not.toHaveTextContent('{name}');
  });

  it('shows the gone-clone sentence alone where nothing opens Project settings', async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(refused(409, { header_code: 'team_skill_unavailable' }));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    expect(await row('small-fix').findByRole('alert')).toHaveTextContent(TEAM_GONE);
    expect(screen.queryByRole('button', { name: OPEN_SETTINGS })).toBeNull();
  });

  it('says the save failed when Keep mine rejects with no Error', async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(undefined);
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    expect(await row('small-fix').findByRole('alert')).toHaveTextContent(SAVE_ERROR);
    expect(writes.reload).not.toHaveBeenCalled();
  });

  it("says a team copy's source is busy when Keep mine answers 503, and reads nothing again", async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(refused(503, { header_code: 'team_skill_unavailable' }));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Keep mine for small-fix' }));
    expect(await row('small-fix').findByRole('alert')).toHaveTextContent(TEAM_BUSY);
    expect(writes.reload).not.toHaveBeenCalled();
  });

  it('reviews the update as a read-only diff, and Keep mine there keeps the copy, closes and focuses the row', async () => {
    const user = userEvent.setup();
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));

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
    // Nothing here picks lines, so the line numbers are no buttons to tab through.
    expect(within(diff).queryAllByRole('button')).toHaveLength(0);
    expect(writes.update).toHaveBeenCalledExactlyOnceWith('small-fix');
    // The footer's Close, beside the header's X.
    expect(within(dialog).getByText('Close', { selector: 'button' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Keep mine' }));
    expect(writes.keepMine).toHaveBeenCalledExactlyOnceWith('small-fix');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row('small-fix').getByRole('heading')));
  });

  it('keeps every line from the first hunk on, a line that reads like a file header included', () => {
    expect(hunksOnly('--- a/SKILL.md\n+++ b/SKILL.md\n@@ -1 +1 @@\n--- a rule\n+++ a rule\n')).toBe('@@ -1 +1 @@\n--- a rule\n+++ a rule');
    expect(hunksOnly('no hunks here')).toBe('no hunks here');
  });

  it("shows the built-in's text now when the version copied isn't kept", async () => {
    const user = userEvent.setup();
    writes.update.mockResolvedValue({ diff: null, current: '## Steps\nRun the tests twice.' });
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));

    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    expect(await within(dialog).findByText('The version you copied isn’t kept, so this shows the built-in as it is now.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Run the tests twice\./)).toHaveTextContent('## Steps Run the tests twice.');
    expect(within(dialog).queryByRole('table')).toBeNull();

    await user.click(within(dialog).getByText('Close', { selector: 'button' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes.keepMine).not.toHaveBeenCalled();
    // Closed unanswered, focus goes back to the button that opened it.
    await waitFor(() => expect(document.activeElement).toBe(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' })));
  });

  it('offers Retry when the update fails to load on the server, and reads it again', async () => {
    const user = userEvent.setup();
    writes.update.mockRejectedValueOnce(refused(500));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));

    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t load the update.');
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByRole('table', { name: 'File diff' })).toBeInTheDocument();
    expect(writes.update).toHaveBeenCalledTimes(2);
  });

  it('offers no Retry when the update read is refused access', async () => {
    const user = userEvent.setup();
    writes.update.mockRejectedValueOnce(refused(403));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));

    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(ACCESS_ERROR);
    expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(writes.reload).not.toHaveBeenCalled();
  });

  it('reads the list again, with no Retry, when the update is gone', async () => {
    const user = userEvent.setup();
    writes.update.mockRejectedValueOnce(refused(409));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));

    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t load the update.');
    expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(writes.reload).toHaveBeenCalledExactlyOnceWith({ afterCurrent: true });
    expect(writes.update).toHaveBeenCalledTimes(1);
  });

  it("says the team skill is gone when the update read finds it gone, with no Retry, and reads the list again", async () => {
    const user = userEvent.setup();
    writes.update.mockRejectedValueOnce(refused(409, { header_code: 'team_skill_not_found' }));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));

    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(TEAM_NOT_FOUND);
    expect(alert).not.toHaveTextContent('Couldn’t load the update.');
    expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(writes.reload).toHaveBeenCalledExactlyOnceWith({ afterCurrent: true });
  });

  it("says the team's source is busy when the update read answers 503, with Retry", async () => {
    const user = userEvent.setup();
    writes.update.mockRejectedValueOnce(refused(503, { code: 'team_skill_unavailable' }));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));

    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(TEAM_BUSY);
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByRole('table', { name: 'File diff' })).toBeInTheDocument();
  });

  it("offers Open Project settings in the update view when its read finds the team's clone gone", async () => {
    const user = userEvent.setup();
    const onOpenProjectSettings = vi.fn();
    writes.update.mockRejectedValueOnce(refused(409, { header_code: 'team_skill_unavailable' }));
    render(<AdaptedSkillsCard onOpenProjectSettings={onOpenProjectSettings} />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));

    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(TEAM_GONE);
    expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
    await user.click(within(alert).getByRole('button', { name: OPEN_SETTINGS }));
    expect(onOpenProjectSettings).toHaveBeenCalledOnce();
  });

  it("offers Open Project settings in the update view when its Keep mine finds the team's clone gone", async () => {
    const user = userEvent.setup();
    const onOpenProjectSettings = vi.fn();
    writes.keepMine.mockRejectedValueOnce(refused(409, { code: 'team_skill_unavailable' }));
    render(<AdaptedSkillsCard onOpenProjectSettings={onOpenProjectSettings} />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));
    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    await within(dialog).findByRole('table', { name: 'File diff' });
    await user.click(within(dialog).getByRole('button', { name: 'Keep mine' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(TEAM_GONE);
    await user.click(within(alert).getByRole('button', { name: OPEN_SETTINGS }));
    expect(onOpenProjectSettings).toHaveBeenCalledOnce();
  });

  it("says a Keep mine refusal in the update view in the refusal's own words", async () => {
    const user = userEvent.setup();
    writes.keepMine.mockRejectedValueOnce(refused(503, { header_code: 'team_skill_unavailable' }));
    render(<AdaptedSkillsCard />);
    await user.click(row('small-fix').getByRole('button', { name: 'Review the update for small-fix' }));
    const dialog = await screen.findByRole('dialog', { name: 'What changed in small-fix' });
    await within(dialog).findByRole('table', { name: 'File diff' });
    await user.click(within(dialog).getByRole('button', { name: 'Keep mine' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(TEAM_BUSY);
  });

  it('asks before Reset, returns focus to Reset on Cancel, and resets only once confirmed', async () => {
    const user = userEvent.setup();
    render(<AdaptedSkillsCard />);
    const resetButton = row('debug').getByRole('button', { name: 'Reset to the built-in for debug' });
    await user.click(resetButton);

    let confirm = await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' });
    expect(within(confirm).getByText("Your changes to debug go, and the built-in's text comes back.")).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(resetButton));
    expect(writes.reset).not.toHaveBeenCalled();

    await user.click(resetButton);
    confirm = await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' });
    await user.click(within(confirm).getByRole('button', { name: 'Reset' }));
    expect(writes.reset).toHaveBeenCalledExactlyOnceWith('debug');
  });

  it("moves focus to the card's heading once Reset is confirmed, and says the Reset finished", async () => {
    const user = userEvent.setup();
    render(<AdaptedSkillsCard />);
    await user.click(row('debug').getByRole('button', { name: 'Reset to the built-in for debug' }));
    const confirm = await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' });
    await user.click(within(confirm).getByRole('button', { name: 'Reset' }));

    await waitFor(() => expect(document.activeElement).toBe(within(card()).getByRole('heading', { name: 'Your copies' })));
    await waitFor(() => expect(within(card()).getByText('Reset debug to the built-in.')).toHaveAttribute('role', 'status'));
  });

  it('says so when Reset fails, and announces no finished Reset', async () => {
    const user = userEvent.setup();
    writes.reset.mockRejectedValue(refused(500));
    render(<AdaptedSkillsCard />);
    await user.click(row('debug').getByRole('button', { name: 'Reset to the built-in for debug' }));
    const confirm = await screen.findByRole('dialog', { name: 'Reset debug to the built-in?' });
    await user.click(within(confirm).getByRole('button', { name: 'Reset' }));

    expect(await row('debug').findByRole('alert')).toHaveTextContent(SAVE_ERROR);
    expect(screen.queryByText('Reset debug to the built-in.')).toBeNull();
  });
});
