import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pick = vi.hoisted(() => vi.fn());
vi.mock('../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../platform/host')>(), host: { pickCodeFolder: pick },
}));

import { FOLDER_SLOT, FolderSettingRow, type FolderSetting, type FolderSettingLabels } from './FolderSettingRow';

const LABELS: FolderSettingLabels = {
  title: 'Notes folder',
  detail: 'Agents keep notes here.',
  own: 'Folder: ' + FOLDER_SLOT,
  inherited: 'Folder: ' + FOLDER_SLOT + ' (the default)',
  none: 'Folder: none',
  loading: 'Loading the folder…',
  readFailed: 'Couldn’t read the folder.',
  retry: 'Retry',
  change: 'Change folder…',
  reset: 'Use the default',
  pickTitle: 'Choose a notes folder',
  saveFailed: 'Couldn’t save the folder.',
  pickFailed: 'Couldn’t open the folder picker.',
};

const INHERITED: FolderSetting = { own: null, effective: '/default' };

function line(text: string) {
  return screen.getByText((_content, node) => node?.tagName === 'P' && node.textContent === text);
}

beforeEach(() => { pick.mockReset(); });

describe('a Project’s folder row', () => {
  it('shows the folder in effect, saves the folder picked, and goes back to the default', async () => {
    const write = vi.fn(async (folder: string | null) => (folder === null ? INHERITED : { own: folder, effective: folder }));
    pick.mockResolvedValue({ ok: true, path: '/mine' });
    render(<FolderSettingRow read={async () => INHERITED} write={write} labels={LABELS} actions="right" place="project" />);
    const row = screen.getByRole('group', { name: 'Notes folder' });
    expect(await within(row).findByText('/default')).toHaveClass('font-mono');
    expect(line('Folder: /default (the default)')).toBeVisible();
    expect(within(row).queryByRole('button', { name: 'Use the default' })).toBeNull();

    fireEvent.click(within(row).getByRole('button', { name: 'Change folder…' }));
    await waitFor(() => expect(line('Folder: /mine')).toBeVisible());
    expect(pick).toHaveBeenCalledWith({ title: 'Choose a notes folder' });
    expect(write).toHaveBeenCalledWith('/mine', expect.any(AbortSignal));

    fireEvent.click(within(row).getByRole('button', { name: 'Use the default' }));
    await waitFor(() => expect(line('Folder: /default (the default)')).toBeVisible());
    expect(write).toHaveBeenLastCalledWith(null, expect.any(AbortSignal));
  });

  it('says why the sidecar refused a folder, and the save failure when the refusal names nothing', async () => {
    const refusal = (error: unknown) => (error instanceof Error && error.message === 'private' ? 'Pick a folder outside Cowork’s own data.' : null);
    const write = vi.fn().mockRejectedValueOnce(new Error('private')).mockRejectedValueOnce(new Error('503'));
    pick.mockResolvedValue({ ok: true, path: '/refused' });
    render(<FolderSettingRow read={async () => INHERITED} write={write} refusal={refusal} labels={LABELS} actions="right" place="project" />);
    const change = await screen.findByRole('button', { name: 'Change folder…' });
    await waitFor(() => expect(change).toBeEnabled());

    fireEvent.click(change);
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick a folder outside Cowork’s own data.');
    expect(line('Folder: /default (the default)')).toBeVisible();

    await waitFor(() => expect(change).toBeEnabled());
    fireEvent.click(change);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the folder.'));
  });

  it('sends nothing for a cancelled dialog, and says when the dialog doesn’t open', async () => {
    const write = vi.fn();
    render(<FolderSettingRow read={async () => INHERITED} write={write} labels={LABELS} actions="right" place="project" />);
    const change = await screen.findByRole('button', { name: 'Change folder…' });
    await waitFor(() => expect(change).toBeEnabled());

    pick.mockResolvedValueOnce({ ok: false, cancelled: true });
    fireEvent.click(change);
    await waitFor(() => expect(change).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();

    pick.mockResolvedValueOnce({ ok: false, reason: 'no window' });
    fireEvent.click(change);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open the folder picker.');
    expect(write).not.toHaveBeenCalled();
  });

  it('offers Retry after a failed read, and reads again', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ own: '/mine', effective: '/mine' });
    render(<FolderSettingRow read={read} write={vi.fn()} labels={LABELS} actions="right" place="project" />);
    expect(await screen.findByText('Couldn’t read the folder.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change folder…' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(line('Folder: /mine')).toBeVisible());
    expect(screen.getByRole('button', { name: 'Use the default' })).toBeEnabled();
  });

  it('opens the system’s plain dialog when the row names no title', async () => {
    pick.mockResolvedValue({ ok: false, cancelled: true });
    const labels = { ...LABELS, pickTitle: undefined };
    render(<FolderSettingRow read={async () => INHERITED} write={vi.fn()} labels={labels} actions="below" place="project" />);
    const change = await screen.findByRole('button', { name: 'Change folder…' });
    fireEvent.click(change);
    await waitFor(() => expect(pick).toHaveBeenCalledOnce());
    expect(pick).toHaveBeenCalledWith();
  });

  it('reads again when another row changes the default', async () => {
    let effective = '/default';
    const read = vi.fn(async () => ({ own: null, effective }));
    const view = render(<FolderSettingRow read={read} write={vi.fn()} revision={0} labels={LABELS} actions="below" place="project" />);
    await waitFor(() => expect(line('Folder: /default (the default)')).toBeVisible());
    effective = '/moved';
    view.rerender(<FolderSettingRow read={read} write={vi.fn()} revision={1} labels={LABELS} actions="below" place="project" />);
    await waitFor(() => expect(line('Folder: /moved (the default)')).toBeVisible());
  });
});

describe('a Settings page’s folder row', () => {
  it('shows nothing when the sidecar has no route for the setting', async () => {
    const read = vi.fn(async () => null);
    const view = render(<FolderSettingRow read={read} write={vi.fn()} labels={LABELS} actions="below" place="page" />);
    await act(async () => {});
    expect(read).toHaveBeenCalledOnce();
    expect(view.container).toBeEmptyDOMElement();
  });

  it('heads the row and keeps its folder and two buttons beside the text, with Clear off while there is nothing to clear', async () => {
    render(<FolderSettingRow read={async () => ({ own: null, effective: null })} write={vi.fn()} labels={LABELS}
      actions="right" place="page" className="page-row" />);
    const row = screen.getByRole('group', { name: 'Notes folder' });
    expect(row).toHaveClass('page-row');
    expect(within(row).getByRole('heading', { level: 3, name: 'Notes folder' })).toBeVisible();
    expect(await within(row).findByText('Folder: none')).toBeVisible();
    expect(within(row).getByRole('button', { name: 'Use the default' })).toBeDisabled();
    await waitFor(() => expect(within(row).getByRole('button', { name: 'Change folder…' })).toBeEnabled());
  });
});
