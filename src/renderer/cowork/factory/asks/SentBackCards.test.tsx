/*
 * A Send back's redo on the work item page: the note card, "Your note for
 * the next run", with the time of the Send back, and the red card an extra
 * folder's refusal draws beside it, as D-NextMore-SentBack-eng5651 draws
 * them. The host and the Project settings opener stand in.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { currentLocale } from '../../../lib/i18n';
import { host as platformHost } from '../../../platform/host';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { ask } from '../inbox/inboxFixtures';
import { clockTime } from '../inbox/inboxLabels';
import { WorkItemStartAsks } from '../start/WorkItemStartAsks';
import { FactoryAskCards } from './FactoryAskCards';
import { sentBackNote } from './SentBackCards';
import type { FactoryAsk } from './types';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(async () => ({ kind: 'ok', value: {
    held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
  } })),
  checkBranch: vi.fn(async () => ({ ok: false, error: 'unavailable' } as const)),
  supportsHostedClaude: () => true, supportsEngine: () => false, readMemory: async () => null,
  preflight: vi.fn<() => Promise<readonly LaunchCheck[]>>(async () => []),
  readPermission: vi.fn(async () => null), heldSetup: vi.fn(async () => null), launch: vi.fn(),
  agents: async () => [], onOpened: () => () => {},
}));
const settings = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [] }), models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => settings.open }));
vi.mock('../start/firstStart', async actual => ({
  ...await actual<typeof import('../start/firstStart')>(), readFirstStart: vi.fn(async () => null), readLaunchOpening: vi.fn(async () => null),
}));

const ITEM = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const HEAD = 'Scope work item 3f9a1c2e (small fix). Read it with work_item_get for 3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f.';
const NOTE = 'Keep the session store as it is. Fix only the cookie parser, and add the regression test.';
const SENT_AT = '2026-12-21T15:14:00Z';
const FOLDER = '/Users/alex/work/fixtures';

/* Plan's redo after a Send back with NOTE, held so it waits on the person. */
function redo(fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('redo', {
    kind: 'next_agent', session_id: 'plan-1', agent_name: 'Scope', project_id: 'p1', work_item_id: ITEM, opened_seq: 9,
    summary: 'Scope is sent back.',
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, redo_of: 'plan-1', sent_back: 'waits', sent_back_at: SENT_AT },
    proposal: { flow_agent: 'start_work', work_kind: 'small_fix', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null,
      ultracode: false, start_line: `${HEAD}\n${NOTE}`, start_line_heads: { claude_code: HEAD, codex_tab: HEAD },
      proposed_by_session_id: null, proposed_by_name: null },
    ...fields,
  });
}
const stopped = (folder: string | null = FOLDER) => redo({ launch_failure_reason: 'extra_folder_unavailable', launch_failure_folder: folder });

function page(asks: FactoryAsk[]) {
  return <WorkItemStartAsks storeKey="store" workItemId={ITEM} workItemTitle="Fix the flaky login test" projectId="p1" asks={asks} answer={vi.fn()} />;
}

const REVISED = () => `You sent Scope back at the hand-off · ${clockTime(SENT_AT, currentLocale())}`;
const group = () => screen.getByRole('group', { name: 'Your note and why Scope didn’t start' });

beforeEach(() => { settings.open.mockReset(); });

describe("a Send back's redo on the work item page", () => {
  it('shows the note in its own card with the time of the Send back', async () => {
    render(page([redo()]));
    const cards = within(await waitFor(group));
    expect(cards.getByText('Your note for the next run')).toBeVisible();
    expect(cards.getByText(NOTE)).toBeVisible();
    expect(cards.getByText(REVISED())).toBeVisible();
    expect(cards.queryByRole('alert')).toBeNull();
  });

  it("shows the red card beside the note where an extra folder stopped it, which names the folder and opens the Project's settings", async () => {
    render(page([stopped()]));
    const card = within(await waitFor(() => within(group()).getByRole('alert')));
    expect(card.getByText('Scope’s new run didn’t start')).toBeVisible();
    const folder = card.getByText(displayFolder(FOLDER, platformHost.homeDir), { selector: 'code' });
    expect(folder.closest('p')).toHaveTextContent(
      `One of the project’s extra folders is missing, moved or can’t be read: ${displayFolder(FOLDER, platformHost.homeDir)}. Start Scope again once the folder is back.`);
    expect(card.getByRole('button', { name: 'Open project settings' })).toHaveClass('btn', 'primary', 'sm');
    expect(card.getByRole('button', { name: 'Edit the note' })).toHaveClass('btn', 'default', 'sm');
    await userEvent.click(card.getByRole('button', { name: 'Open project settings' }));
    expect(settings.open).toHaveBeenCalledExactlyOnceWith('p1');
    /* The red card says it once: the reopened ask's own refusal card stays away. */
    expect(screen.queryByText(/One of this project’s extra folders/)).toBeNull();
  });

  it('says the same with no folder where the sidecar kept none', async () => {
    render(page([stopped(null)]));
    const card = within(await waitFor(() => within(group()).getByRole('alert')));
    expect(card.getByText('One of the project’s extra folders is missing, moved or can’t be read. Start Scope again once the folder is back.')).toBeVisible();
  });

  it("opens the redo's start line from Edit the note, and an edit there changes the note it starts with", async () => {
    render(page([stopped()]));
    await userEvent.click(await within(await waitFor(group)).findByRole('button', { name: 'Edit the note' }));
    const line = await screen.findByRole('textbox', { name: 'Start line' });
    await waitFor(() => expect(line).toHaveFocus());
    expect(line).toHaveValue(`${HEAD}\n${NOTE}`);
    /* Details says the refusal once too: the red card names it under the row. */
    expect(screen.queryByText(/didn't start: one of the project’s extra folders/)).toBeNull();
  });

  it("opens the card's own start line from Edit the note on the Inbox card", async () => {
    render(<FactoryAskCards asks={[stopped()]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />);
    /* The red card says it once: the reopened ask's own refusal card stays away. */
    await screen.findByText('Scope’s new run didn’t start');
    expect(screen.queryByText(/didn't start: one of the project’s extra folders/)).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit the note' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Start line' })).toHaveFocus());
  });

  it('shows no cards on a hand-off that no Send back opened, and no red card for another failure', async () => {
    const { unmount } = render(page([redo({ handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } })]));
    expect(screen.queryByText('Your note for the next run')).toBeNull();
    unmount();
    render(page([redo({ launch_failure_reason: 'spawn_failed' })]));
    await waitFor(group);
    expect(within(group()).queryByRole('alert')).toBeNull();
  });
});

describe("the redo's note", () => {
  it('is the start line after the opening words for its harness, or after its first line where the sidecar sent no heads', () => {
    expect(sentBackNote(redo())).toBe(NOTE);
    const noHeads = redo();
    expect(sentBackNote({ ...noHeads, proposal: { ...noHeads.proposal!, start_line_heads: undefined } })).toBe(NOTE);
    expect(sentBackNote({ ...noHeads, proposal: { ...noHeads.proposal!, start_line: HEAD } })).toBeNull();
    expect(sentBackNote(redo({ handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } }))).toBeNull();
  });
});
