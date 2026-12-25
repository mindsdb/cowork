import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestoreCard as RestoreCardData, RestoreStopNotice } from '../../../../shared/factory-launch';

const launch = vi.hoisted(() => ({
  restoreCard: vi.fn<() => Promise<RestoreCardData | null>>(),
  dismissRestoreCard: vi.fn<() => Promise<void>>(async () => {}),
  extraFoldersUnavailable: vi.fn<() => Promise<readonly RestoreStopNotice[]>>(),
  dismissExtraFolderUnavailable: vi.fn<(sessionId: string) => Promise<void>>(async () => {}),
  retryExtraFolders: vi.fn<() => Promise<void>>(async () => {}),
  notices: new Set<(notice: RestoreStopNotice) => void>(),
  opened: new Set<(agent: { sessionId: string }) => void>(),
  relaunched: new Set<(sessionId: string) => void>(),
  openProjectSettings: vi.fn<(projectId: string) => void>(),
}));
vi.mock('../../../platform/host', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../platform/host')>();
  return {
    ...original,
    host: { ...original.host, homeDir: '/Users/alex' },
    factoryLaunch: {
      restoreCard: launch.restoreCard,
      dismissRestoreCard: launch.dismissRestoreCard,
      onRestoreCard: () => () => {},
      extraFoldersUnavailable: launch.extraFoldersUnavailable,
      dismissExtraFolderUnavailable: launch.dismissExtraFolderUnavailable,
      retryExtraFolders: launch.retryExtraFolders,
      onExtraFolderUnavailable: (listener: (notice: RestoreStopNotice) => void) => {
        launch.notices.add(listener);
        return () => { launch.notices.delete(listener); };
      },
      onOpened: (listener: (agent: { sessionId: string }) => void) => {
        launch.opened.add(listener);
        return () => { launch.opened.delete(listener); };
      },
      onRelaunched: (listener: (sessionId: string) => void) => {
        launch.relaunched.add(listener);
        return () => { launch.relaunched.delete(listener); };
      },
    },
  };
});
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => launch.openProjectSettings }));

import { RestoreCard, type RestoreNoticeAgent } from './RestoreCard';

const NOTES = '/Users/alex/factory-notes';
const LINE = 'Couldn’t come back: ~/factory-notes is missing or can’t be used. Put it back or take it off the list, then Retry.';

function closedAt(hours: number, minutes: number): string {
  const day = new Date();
  day.setHours(hours, minutes, 0, 0);
  return day.toISOString();
}

/* R13-Restore v2: Build came back with a step to continue, Review came back
   idle, and the coordinator waits for ~/factory-notes. */
const CARD: RestoreCardData = {
  closedAt: closedAt(21, 41),
  agentCount: 3,
  agents: [
    { sessionId: 's1', name: 'build-12', flowAgent: 'build', workItemTitle: 'Add retry to the sync job', projectLabel: null, back: 'back' },
    { sessionId: 's2', name: 'review-12', flowAgent: 'review', workItemTitle: 'Speed up the test suite', projectLabel: null, back: 'back_idle' },
    { sessionId: 's3', name: 'coord-auth', flowAgent: 'coordinator', workItemTitle: null, projectLabel: 'auth', back: 'not_back' },
  ],
};

const AGENTS: Record<string, RestoreNoticeAgent> = {
  s1: { name: 'build-12', flowAgent: 'build', workItemTitle: 'Add retry to the sync job', projectLabel: 'auth', projectId: 'p-auth', state: 'working' },
  s2: { name: 'review-12', flowAgent: 'review', workItemTitle: 'Speed up the test suite', projectLabel: 'auth', projectId: 'p-auth', state: 'idle' },
  s3: { name: 'coord-auth', flowAgent: 'coordinator', workItemTitle: null, projectLabel: 'auth', projectId: 'p-auth' },
  s4: { name: 'build-14', flowAgent: 'build', workItemTitle: 'Document the Library tray', projectLabel: 'docs', projectId: 'p-docs' },
};
const noticeAgent = (sessionId: string) => AGENTS[sessionId];

function push(notice: RestoreStopNotice) {
  act(() => { for (const listener of launch.notices) listener(notice); });
}

beforeEach(() => {
  launch.restoreCard.mockReset().mockResolvedValue(null);
  launch.extraFoldersUnavailable.mockReset().mockResolvedValue([]);
  launch.dismissRestoreCard.mockClear();
  launch.dismissExtraFolderUnavailable.mockClear();
  launch.retryExtraFolders.mockReset().mockResolvedValue(undefined);
  launch.openProjectSettings.mockClear();
  launch.notices.clear();
  launch.relaunched.clear();
  launch.opened.clear();
});

describe('RestoreCard and the extra folder notices', () => {
  it("names the missing folder on the agent's row of the unexpected-close card, with Retry and Project settings", async () => {
    launch.restoreCard.mockResolvedValue(CARD);
    launch.extraFoldersUnavailable.mockResolvedValue([{ sessionId: 's3', folder: NOTES }]);
    render(<RestoreCard noticeAgent={noticeAgent} />);
    const rows = await screen.findAllByRole('listitem');
    expect(rows.map(row => row.textContent)).toEqual([
      'Build· Add retry to the sync jobBack',
      'Review· Speed up the test suiteBack, idle',
      `Coordinator· auth${LINE}RetryProject settings`,
    ]);
    await userEvent.click(within(rows[2]).getByRole('button', { name: 'Project settings' }));
    expect(launch.openProjectSettings).toHaveBeenCalledExactlyOnceWith('p-auth');
  });

  it('prefers a newer refusal over the folder warning after a retry', async () => {
    launch.restoreCard.mockResolvedValue({ ...CARD, agents: [{ ...CARD.agents[0], previousLaunchSeq: 7 }] });
    launch.extraFoldersUnavailable.mockResolvedValue([{ sessionId: 's1', folder: NOTES }]);
    const listed = (launchSeq: number): RestoreNoticeAgent => ({
      ...AGENTS.s1, launchSeq, state: 'stopped', lineCode: 'not_back', canResume: true,
    });
    const view = render(<RestoreCard noticeAgent={() => listed(7)} />);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
    view.rerender(<RestoreCard noticeAgent={() => listed(8)} />);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Resume Build' })).toBeEnabled();
  });

  /* The Library folder check stops a restore whose config folder is, holds
     or sits inside a Project's Library folder. The row names both folders
     and offers Retry, and Project settings can't move a config folder. */
  it("names both folders on the row of an agent the Library folder check kept back, with Retry", async () => {
    launch.restoreCard.mockResolvedValue(CARD);
    launch.extraFoldersUnavailable.mockResolvedValue([
      { sessionId: 's3', overlap: { libraryFolder: '/Users/alex/notes', configFolder: '/Users/alex/notes/claude' } },
    ]);
    const view = render(<RestoreCard noticeAgent={noticeAgent} />);
    const rows = await screen.findAllByRole('listitem');
    expect(rows[2].textContent).toBe('Coordinator· auth'
      + 'An agent keeps its settings in ~/notes/claude, which is, holds or sits inside ~/notes, a Project’s Library folder, so the agent '
      + 'would write its own files there. If your shell sets CLAUDE_CONFIG_DIR, CLAUDE_CODE_PLUGIN_CACHE_DIR or CODEX_HOME to ~/notes/claude, '
      + 'set it to a folder outside ~/notes that doesn’t hold it either, then try again. Otherwise, delete the Project whose Library folder '
      + 'is ~/notes.Retry');
    expect(within(rows[2]).queryByRole('button', { name: 'Project settings' })).toBeNull();
    await userEvent.click(within(rows[2]).getByRole('button', { name: 'Retry' }));
    expect(launch.retryExtraFolders).toHaveBeenCalledOnce();
    await act(async () => {});
    view.unmount();
  });

  it('shows the agents an extra folder kept back on a card of their own when no unexpected close left one', async () => {
    launch.extraFoldersUnavailable.mockResolvedValue([{ sessionId: 's3', folder: NOTES }]);
    const view = render(<RestoreCard noticeAgent={noticeAgent} />);
    expect(await screen.findByText('An agent couldn’t come back')).toBeVisible();
    expect(screen.getAllByRole('listitem').map(row => row.textContent)).toEqual([`Coordinator· auth${LINE}RetryProject settings`]);

    push({ sessionId: 's4', folder: '/Volumes/Team/prompts' });
    expect(screen.getByText('2 agents couldn’t come back')).toBeVisible();
    expect(screen.getAllByRole('listitem')[1].textContent).toBe(
      'Build· Document the Library trayCouldn’t come back: /Volumes/Team/prompts is missing or can’t be used. '
      + 'Put it back or take it off the list, then Retry.RetryProject settings');
    view.unmount();
  });

  it('waits for the snapshot to list an agent the card does not name', async () => {
    launch.extraFoldersUnavailable.mockResolvedValue([{ sessionId: 's9', folder: NOTES }]);
    const view = render(<RestoreCard noticeAgent={noticeAgent} />);
    await act(async () => {});
    expect(view.container.textContent).toBe('');
    view.rerender(<RestoreCard noticeAgent={(id) => (id === 's9' ? AGENTS.s4 : undefined)} />);
    expect(screen.getByText('An agent couldn’t come back')).toBeVisible();
  });

  it('runs the restore again on Retry and keeps only the notices main still holds', async () => {
    launch.extraFoldersUnavailable.mockResolvedValueOnce([{ sessionId: 's3', folder: NOTES }, { sessionId: 's4', folder: NOTES }]);
    let finish!: () => void;
    launch.retryExtraFolders.mockReturnValue(new Promise<void>((done) => { finish = done; }));
    render(<RestoreCard noticeAgent={noticeAgent} />);
    const [retry] = await screen.findAllByRole('button', { name: 'Retry' });
    await userEvent.click(retry);
    expect(launch.retryExtraFolders).toHaveBeenCalledTimes(1);
    for (const button of screen.getAllByRole('button', { name: 'Retry' })) expect(button).toHaveAttribute('aria-disabled', 'true');

    launch.extraFoldersUnavailable.mockResolvedValueOnce([{ sessionId: 's4', folder: NOTES }]);
    await act(async () => { finish(); });
    expect(screen.getByText('An agent couldn’t come back')).toBeVisible();
    expect(screen.getAllByRole('listitem').map(row => row.textContent?.split('·')[1]?.split('Couldn’t')[0])).toEqual([' Document the Library tray']);
    expect(screen.getByRole('button', { name: 'Retry' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('drops the notice of an agent that came back', async () => {
    launch.extraFoldersUnavailable.mockResolvedValue([{ sessionId: 's3', folder: NOTES }]);
    const view = render(<RestoreCard noticeAgent={noticeAgent} />);
    await screen.findByText('An agent couldn’t come back');
    act(() => { for (const listener of launch.relaunched) listener('s3'); });
    expect(view.container.textContent).toBe('');
  });

  it('dismisses the card and every notice it shows', async () => {
    launch.restoreCard.mockResolvedValue(CARD);
    launch.extraFoldersUnavailable.mockResolvedValue([{ sessionId: 's3', folder: NOTES }, { sessionId: 's4', folder: NOTES }]);
    const view = render(<RestoreCard noticeAgent={noticeAgent} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(view.container.textContent).toBe('');
    expect(launch.dismissRestoreCard).toHaveBeenCalledTimes(1);
    expect(launch.dismissExtraFolderUnavailable.mock.calls.map(([id]) => id).sort()).toEqual(['s3', 's4']);
  });

  it('drops a manual Resume notice even when the initial read still has it', async () => {
    let answer!: (kept: readonly RestoreStopNotice[]) => void;
    launch.extraFoldersUnavailable.mockReturnValue(new Promise((done) => { answer = done; }));
    const view = render(<RestoreCard noticeAgent={noticeAgent} />);
    push({ sessionId: 's3', folder: NOTES });
    await screen.findByText('An agent couldn’t come back');
    act(() => { for (const listener of launch.opened) listener({ sessionId: 's3' }); });
    await act(async () => { answer([{ sessionId: 's3', folder: NOTES }]); });
    expect(view.container.textContent).toBe('');
  });

  it('keeps a notice pushed while the kept ones were read', async () => {
    let answer!: (kept: readonly RestoreStopNotice[]) => void;
    launch.extraFoldersUnavailable.mockReturnValue(new Promise((done) => { answer = done; }));
    render(<RestoreCard noticeAgent={noticeAgent} />);
    push({ sessionId: 's3', folder: '/Users/alex/newer' });
    await act(async () => { answer([{ sessionId: 's3', folder: NOTES }, { sessionId: 's4', folder: NOTES }]); });
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows.some(row => row.textContent?.includes('~/newer'))).toBe(true);
    expect(rows.some(row => row.textContent?.includes('Coordinator') && row.textContent.includes('~/factory-notes'))).toBe(false);
  });
});
