import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { DeleteRecordsConfirm, useRecordsDeletes } from './DeleteRecordsConfirm';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status });
const deleted = () => new Response(null, { status: 204 });

const onClose = vi.fn();
const onDeleted = vi.fn();
const deletes = () => vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'DELETE');

beforeEach(() => {
  vi.mocked(authFetch).mockImplementation(async () => deleted());
});
afterEach(() => { vi.resetAllMocks(); });

/* The confirm as the Agents list shows it, over the list's deletes. */
function Confirm({ name, sessionId }: { name: string; sessionId: string }) {
  const deletes = useRecordsDeletes(onDeleted);
  return <DeleteRecordsConfirm sessionId={sessionId} name={name} deletes={deletes} onClose={onClose} />;
}

async function shown(name = 'Build', sessionId = 's1') {
  render(<Confirm sessionId={sessionId} name={name} />);
  const dialog = await screen.findByRole('dialog', { name: `Delete ${name}’s records?` });
  return { dialog: within(dialog), remove: within(dialog).getByRole('button', { name: 'Delete records' }) };
}

describe("Delete records…'s confirm", () => {
  it('names what goes and what stays, and that only a stopped or ended agent’s records can go', async () => {
    const { dialog, remove } = await shown();
    expect(dialog.getByText('This deletes Build’s chat view, its time and cost, and Cowork’s copy of its transcript. '
      + 'The work item, its findings, its notes and its PRs stay.')).toBeVisible();
    const note = dialog.getByText('Only a stopped or ended agent’s records can be deleted. '
      + 'A running agent asks you to stop it first.');
    expect(note).toBeVisible();
    // ConfirmModal's own note, as Delete all's confirm and the D-Delete board draw it: muted, 12px under the message.
    expect(note).toHaveClass('s-body');
    expect(note.style.color).toBe('var(--ink-3)');
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(remove).toBeEnabled();
    expect(dialog.queryByRole('textbox')).toBeNull();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('focuses Delete records, and Escape or Cancel closes it without a request, as End agent’s confirm does', async () => {
    const { dialog, remove } = await shown();
    await waitFor(() => expect(remove).toHaveFocus());
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(authFetch).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('confirms with Enter once the dialog is open', async () => {
    await shown();
    await act(() => new Promise(done => setTimeout(done)));
    fireEvent.keyDown(document.body, { key: 'Enter' });
    await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
    expect(deletes()).toHaveLength(1);
  });

  it('deletes once per click, and reports the delete', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const { dialog, remove } = await shown();
    await userEvent.click(remove);
    await userEvent.click(remove);
    expect(deletes()).toHaveLength(1);
    expect(String(deletes()[0][0])).toBe('http://localhost/api/v1/factory/sessions/s1/records');
    expect(dialog.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    finish(deleted());
    await waitFor(() => expect(onDeleted).toHaveBeenCalledExactlyOnceWith('s1'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('sends one delete for two calls in the same tick, before the confirm draws its busy state', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const { result } = renderHook(() => useRecordsDeletes(onDeleted));
    act(() => {
      void result.current.remove('s1');
      void result.current.remove('s1');
    });
    expect(deletes()).toHaveLength(1);
    expect(result.current.running).toEqual(new Set(['s1']));
    await act(async () => { finish(deleted()); });
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith('s1');
    expect(result.current.running).toEqual(new Set());
  });

  it("keeps each agent's delete and failure apart, and forgets a failure once dismissed", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(json({ detail: 'agent_running' }, 409));
    const { result } = renderHook(() => useRecordsDeletes(onDeleted));
    await act(async () => {
      await Promise.all([result.current.remove('s1'), result.current.remove('s2')]);
    });
    expect(deletes().map(([url]) => String(url))).toEqual([
      'http://localhost/api/v1/factory/sessions/s1/records', 'http://localhost/api/v1/factory/sessions/s2/records']);
    expect([...result.current.failures]).toEqual([['s1', 'agent_running']]);
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith('s2');
    act(() => { result.current.dismiss('s1'); });
    expect(result.current.failures.size).toBe(0);
  });

  it('closes on Escape or Cancel while the delete runs, and still reports the delete that answers later', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const { dialog, remove } = await shown();
    await userEvent.click(remove);
    expect(dialog.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(deletes()).toHaveLength(1);
    expect(onDeleted).not.toHaveBeenCalled();
    finish(deleted());
    await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
  });

  it('shows a delete that runs as running in a confirm opened again for the same agent, and sends no second one', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const { result } = renderHook(() => useRecordsDeletes(onDeleted));
    act(() => { void result.current.remove('s1'); });
    render(<DeleteRecordsConfirm sessionId="s1" name="Build" deletes={result.current} onClose={onClose} />);
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete Build’s records?' }));
    const busy = dialog.getByRole('button', { name: 'Deleting…' });
    expect(busy).toBeDisabled();
    await userEvent.click(busy);
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(deletes()).toHaveLength(1);
    await act(async () => { finish(json({ detail: 'Internal Server Error' }, 500)); });
    expect(result.current.failures.get('s1')).toBe('failed');
  });

  it('says the agent runs when the sidecar refuses a running agent, and deletes on the next try', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(json({ detail: 'agent_running' }, 409));
    const { dialog, remove } = await shown();
    await userEvent.click(remove);
    expect(await dialog.findByRole('alert')).toHaveTextContent('Build is running. Stop it first, then delete its records.');
    expect(onDeleted).not.toHaveBeenCalled();
    await waitFor(() => expect(remove).toBeEnabled());
    await userEvent.click(remove);
    await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
    expect(deletes()).toHaveLength(2);
  });

  it('says Cowork deleted the records but not every copy when the cleanup after the commit failed, and a retry runs it again', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(json({ detail: 'records_delete_cleanup_failed' }, 500));
    const { dialog, remove } = await shown();
    await userEvent.click(remove);
    expect(await dialog.findByRole('alert'))
      .toHaveTextContent('Cowork deleted Build’s records but couldn’t finish removing their copies. Try again.');
    expect(onDeleted).not.toHaveBeenCalled();
    await waitFor(() => expect(remove).toBeEnabled());
    await userEvent.click(remove);
    await waitFor(() => expect(onDeleted).toHaveBeenCalledExactlyOnceWith('s1'));
    expect(deletes()).toHaveLength(2);
  });

  it('names no reason for any other failure, and lets the user try again', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(json({ detail: 'Not Found' }, 404))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { dialog, remove } = await shown();
    await userEvent.click(remove);
    expect(await dialog.findByRole('alert')).toHaveTextContent('Couldn’t delete Build’s records. Try again.');
    await waitFor(() => expect(remove).toBeEnabled());
    await userEvent.click(remove);
    await waitFor(() => expect(deletes()).toHaveLength(2));
    expect(dialog.getByRole('alert')).toHaveTextContent('Couldn’t delete Build’s records. Try again.');
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('leaves only Cancel once the sidecar holds no such agent of this account', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(json({ detail: 'unknown_agent' }, 404));
    const { dialog, remove } = await shown();
    await userEvent.click(remove);
    expect(await dialog.findByRole('alert')).toHaveTextContent('Cowork couldn’t find Build.');
    expect(remove).toBeDisabled();
    await userEvent.click(remove);
    expect(deletes()).toHaveLength(1);
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
