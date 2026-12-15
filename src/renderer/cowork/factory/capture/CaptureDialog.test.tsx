import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TODO_TEXT_MAX, TODO_TITLE_MAX } from '../../../../shared/factory-contract';
import { ToastProvider } from '../../components/ui/Toast';
import { usesMacShortcuts } from '../../lib/shortcutLabel';
import { calendarDate } from '../inbox/inboxLabels';
import { workItem, workItemUuid } from '../inbox/inboxFixtures';
import { readPage, type PageDetail } from '../library/pages';
import { forgetTodoStart, requestTodoStart } from '../start/todoStart';
import { captureTodo, deleteTodo, WorkItemRequestError, type WorkItem } from '../workItems';
import { CaptureDialog } from './CaptureDialog';
import { openCapture, readCaptureDraft } from './captureStore';

vi.mock('../workItems', async importActual => ({
  ...await importActual<typeof import('../workItems')>(), captureTodo: vi.fn(), deleteTodo: vi.fn(),
}));
vi.mock('../library/pages', async importActual => ({
  ...await importActual<typeof import('../library/pages')>(), readPage: vi.fn(),
}));
vi.mock('../start/todoStart', () => ({ requestTodoStart: vi.fn(), forgetTodoStart: vi.fn() }));

const general = { id: 'p-general', name: '_general-1', display_label: 'general' };
const web = { id: 'p-web', name: 'web-app', display_name: 'Web App' };
const STORE = 'user1';
const onOpenItem = vi.fn();
const TODO_ID = workItemUuid(31);

function todo(fields: Partial<WorkItem> = {}): WorkItem {
  return workItem(31, { item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, work_kind: null, ...fields });
}

function tomorrow(): string {
  const now = new Date();
  return calendarDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime());
}

const command = () => (usesMacShortcuts() ? '{Meta>}{Enter}{/Meta}' : '{Control>}{Enter}{/Control}');

beforeEach(() => {
  vi.mocked(captureTodo).mockReset();
  vi.mocked(deleteTodo).mockReset();
  vi.mocked(readPage).mockReset();
  vi.mocked(requestTodoStart).mockReset();
  vi.mocked(forgetTodoStart).mockReset();
  onOpenItem.mockReset();
  sessionStorage.clear();
  vi.mocked(captureTodo).mockImplementation(async capture => todo({ title: capture.title, project_id: capture.project_id }));
});

function show() {
  return render(<ToastProvider>
    <CaptureDialog storeKey={STORE} projects={[general, web]} defaultProjectId={general.id} onOpenItem={onOpenItem} />
  </ToastProvider>);
}

/* The box, by its name: the To-do added toast is a dialog too. */
const dialog = () => screen.getByRole('dialog', { name: 'Capture a to-do' });
const captureBox = () => screen.queryByRole('dialog', { name: 'Capture a to-do' });
const title = () => within(dialog()).getByRole('textbox', { name: 'To-do title' });

describe('Capture', () => {
  it('opens an empty box over the window with its hints, and Add sends what the title says', async () => {
    const user = userEvent.setup();
    show();
    expect(captureBox()).toBeNull();
    act(() => openCapture());
    expect(dialog()).toHaveAttribute('aria-modal', 'true');
    expect(dialog()).toHaveTextContent('Esc keeps what you typed for next time');
    await waitFor(() => expect(title()).toHaveFocus());
    expect(title()).toHaveValue('');
    expect(within(dialog()).getByRole('button', { name: /^Add/ })).toBeDisabled();
    expect(within(dialog()).getByRole('button', { name: 'Project: general' })).toBeInTheDocument();
    await user.type(title(), 'Rotate the staging deploy key NW-128 tomorrow #web-app');
    expect(within(dialog()).getByRole('button', { name: 'Project: Web App' })).toBeInTheDocument();
    expect(within(dialog()).getByRole('button', { name: /^Due: / })).not.toHaveAccessibleName('Due: Set due date');
    await user.keyboard('{Enter}');
    expect(captureTodo).toHaveBeenCalledExactlyOnceWith({
      title: 'Rotate the staging deploy key NW-128', project_id: web.id, note: null, quote: null, origin: null,
      priority: 0, due: tomorrow(), ticket_refs: ['NW-128'],
    });
    await waitFor(() => expect(captureBox()).toBeNull());
    expect(await screen.findByText('To-do added: Rotate the staging deploy key NW-128')).toBeInTheDocument();
    expect(requestTodoStart).not.toHaveBeenCalled();
    expect(readCaptureDraft(STORE)).toBeNull();
  });

  it('fills the title from the quote’s first line and names the Library page it came from, with its work item', async () => {
    vi.mocked(readPage).mockResolvedValue({
      page_id: 'pg_1', kind: 'findings', title: 'Login flake: the cookie parser throws', work_item_id: 'w1',
      work_item_title: 'Fix the flaky login test',
    } as PageDetail);
    show();
    const origin = { page_id: 'pg_1', session_id: null, url: null, line: 3 };
    act(() => openCapture({ quote: '\n  run the login test 50 times before review  \nthen ship', origin }));
    expect(title()).toHaveValue('run the login test 50 times before review');
    expect(within(dialog()).getByText(/then ship/)).toBeInTheDocument();
    expect(await within(dialog()).findByText('From the finding Login flake: the cookie parser throws · on Fix the flaky login test'))
      .toBeInTheDocument();
    expect(readPage).toHaveBeenCalledWith('pg_1', expect.any(AbortSignal));
    await userEvent.setup().click(within(dialog()).getByRole('button', { name: /^Add/ }));
    expect(captureTodo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: 'run the login test 50 times before review', quote: '\n  run the login test 50 times before review  \nthen ship',
      note: null, origin,
    }));
  });

  it('shows the source line an opening brings, and a tray row’s note', () => {
    show();
    act(() => openCapture({ quote: 'Every failure follows', note: 'Is this only on staging?',
      origin: { page_id: null, session_id: 'sess-12', url: null, line: null }, sourceLabel: 'From build-12’s chat' }));
    expect(within(dialog()).getByText('Is this only on staging?')).toBeInTheDocument();
    expect(within(dialog()).getByText('From build-12’s chat')).toBeInTheDocument();
    expect(readPage).not.toHaveBeenCalled();
  });

  it('lets a pick in a pill win over the title’s words', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await user.type(title(), 'Ship the fix tomorrow #web-app');
    await user.click(within(dialog()).getByRole('button', { name: 'Priority: No priority' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    await user.click(within(dialog()).getByRole('button', { name: 'Project: Web App' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'general' }));
    await user.click(within(dialog()).getByRole('button', { name: /^Due: / }));
    fireEvent.change(within(dialog()).getByLabelText('Due'), { target: { value: '2026-12-20' } });
    await user.click(within(dialog()).getByRole('button', { name: 'Apply' }));
    await user.click(within(dialog()).getByRole('button', { name: /^Add/ }));
    expect(captureTodo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: 'Ship the fix', project_id: general.id, priority: 2, due: '2026-12-20',
    }));
  });

  it('keeps the title and picks on Esc for the next plain C, and starts fresh from a new quote', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await user.type(title(), 'Read the flaky test logs');
    await user.click(within(dialog()).getByRole('button', { name: 'Priority: No priority' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /^Urgent/ }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(captureBox()).toBeNull());
    expect(captureTodo).not.toHaveBeenCalled();
    act(() => openCapture());
    expect(title()).toHaveValue('Read the flaky test logs');
    expect(within(dialog()).getByRole('button', { name: 'Priority: Urgent' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(captureBox()).toBeNull());
    act(() => openCapture({ quote: 'Run the login test 50 times' }));
    expect(title()).toHaveValue('Run the login test 50 times');
    expect(within(dialog()).getByRole('button', { name: 'Priority: No priority' })).toBeInTheDocument();
  });

  it('closes when Factory’s view leaves the window, and keeps the draft for the next plain C', async () => {
    const user = userEvent.setup();
    const { unmount } = show();
    act(() => openCapture({ quote: 'Every failure follows' }));
    await user.type(title(), ' a cookie change');
    unmount();
    show();
    expect(captureBox()).toBeNull();
    act(() => openCapture());
    expect(title()).toHaveValue('Every failure follows a cookie change');
    expect(within(dialog()).getByText('Every failure follows')).toBeInTheDocument();
  });

  it('adds the to-do and opens the Start box on it with ⌘↵', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await user.type(title(), 'Fix the flaky login test');
    await user.keyboard(command());
    await waitFor(() => expect(requestTodoStart).toHaveBeenCalledOnce());
    expect(captureTodo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'Fix the flaky login test', project_id: general.id }));
    expect(requestTodoStart).toHaveBeenCalledWith(expect.objectContaining({ id: TODO_ID, title: 'Fix the flaky login test' }));
    expect(captureBox()).toBeNull();
    expect(await screen.findByText('To-do added: Fix the flaky login test')).toBeInTheDocument();
  });

  it('holds both buttons and the box while the capture runs', async () => {
    const user = userEvent.setup();
    let answer: (item: WorkItem) => void = () => {};
    vi.mocked(captureTodo).mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    show();
    act(() => openCapture());
    await user.type(title(), 'Fix the export');
    await user.keyboard('{Enter}');
    expect(within(dialog()).getByRole('button', { name: /^Add/ })).toBeDisabled();
    expect(within(dialog()).getByRole('button', { name: /^Start work/ })).toBeDisabled();
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(dialog()).toBeInTheDocument();
    expect(captureTodo).toHaveBeenCalledOnce();
    await act(async () => { answer(todo({ title: 'Fix the export' })); });
    await waitFor(() => expect(captureBox()).toBeNull());
  });

  it('shows a refused capture in the box and keeps the text, and adds without the gone page’s link or its line on Add again', async () => {
    const user = userEvent.setup();
    vi.mocked(readPage).mockResolvedValue({ page_id: 'pg_gone', kind: 'findings', title: 'Login flake', work_item_id: null,
      work_item_title: null } as PageDetail);
    vi.mocked(captureTodo).mockRejectedValueOnce(new WorkItemRequestError(422, 'origin_page_unknown',
      { detail: 'origin_page_unknown' }, 'origin_page_unknown'));
    show();
    act(() => openCapture({ quote: 'Every failure follows', origin: { page_id: 'pg_gone', session_id: null, url: null, line: 3 } }));
    expect(await within(dialog()).findByText('From the finding Login flake')).toBeInTheDocument();
    await waitFor(() => expect(title()).toHaveFocus());
    await user.keyboard('{Enter}');
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(
      'The page this text came from is gone, so the to-do keeps the text without its link. Add again to save it.');
    expect(title()).toHaveValue('Every failure follows');
    expect(within(dialog()).queryByText('From the finding Login flake')).toBeNull();
    expect(within(dialog()).getByRole('button', { name: /^Add/ })).toBeEnabled();
    await user.click(within(dialog()).getByRole('button', { name: /^Add/ }));
    expect(captureTodo).toHaveBeenLastCalledWith(expect.objectContaining({ quote: 'Every failure follows', origin: null }));
    await waitFor(() => expect(captureBox()).toBeNull());
  });

  it('keeps the plain C draft through a ⇧C opening that ends with Esc or Add', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await user.type(title(), 'Rotate the deploy key tomorrow');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(captureBox()).toBeNull());
    act(() => openCapture({ quote: 'Every failure follows a login response' }));
    expect(title()).toHaveValue('Every failure follows a login response');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(captureBox()).toBeNull());
    act(() => openCapture({ quote: 'Run the login test 50 times' }));
    await user.click(within(dialog()).getByRole('button', { name: /^Add/ }));
    await waitFor(() => expect(captureBox()).toBeNull());
    act(() => openCapture());
    expect(title()).toHaveValue('Rotate the deploy key tomorrow');
  });

  it('sends a title a quote filled in as it reads, and reads its words only once the user changes it', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture({ quote: 'The nightly job fails again tomorrow #web-app NW-128' }));
    expect(title()).toHaveValue('The nightly job fails again tomorrow #web-app NW-128');
    expect(within(dialog()).getByRole('button', { name: 'Project: general' })).toBeInTheDocument();
    expect(within(dialog()).getByRole('button', { name: 'Due: Set due date' })).toBeInTheDocument();
    await user.click(within(dialog()).getByRole('button', { name: /^Add/ }));
    expect(captureTodo).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'The nightly job fails again tomorrow #web-app NW-128', project_id: general.id, due: null, ticket_refs: null,
    }));
    act(() => openCapture({ quote: 'The nightly job fails again tomorrow #web-app NW-128' }));
    await user.type(title(), '!');
    expect(within(dialog()).getByRole('button', { name: 'Project: Web App' })).toBeInTheDocument();
  });

  it('cuts a long quote and its title at whole code points, so an emoji at the cut never splits', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture({ quote: 'a'.repeat(TODO_TEXT_MAX - 1) + '😀 and more' }));
    expect(title()).toHaveValue('a'.repeat(TODO_TITLE_MAX));
    expect(title()).toHaveAttribute('maxLength', String(TODO_TITLE_MAX));
    await user.click(within(dialog()).getByRole('button', { name: /^Add/ }));
    expect(captureTodo).toHaveBeenLastCalledWith(expect.objectContaining({ quote: 'a'.repeat(TODO_TEXT_MAX - 1) + '😀' }));
  });

  it('sends no origin for an opening whose origin names no source', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture({ quote: 'Every failure follows', origin: { page_id: null, session_id: null, url: null, line: 4 } }));
    await user.click(within(dialog()).getByRole('button', { name: /^Add/ }));
    expect(captureTodo).toHaveBeenLastCalledWith(expect.objectContaining({ quote: 'Every failure follows', origin: null }));
  });

  it('draws No priority as the board’s dash in its pill, and a picked priority as its mark', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    const pill = () => within(dialog()).getByRole('button', { name: /^Priority: / });
    expect(pill().querySelector('.factory-capture__no-priority')).not.toBeNull();
    expect(pill().querySelector('.factory-work-priority')).toBeNull();
    await user.click(pill());
    await user.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    expect(pill().querySelector('.factory-capture__no-priority')).toBeNull();
    expect(pill().querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '2');
  });

  /* The capture's refusals, in the bodies cowork-server sends: a 404 detail, a
     422 code, FastAPI's list of field errors, and desktop main's 403. */
  it.each([
    [new WorkItemRequestError(403, null, null, 'Forbidden'), 'Reopen Capture in the Cowork window and try again.'],
    [new WorkItemRequestError(404, 'project_not_found', { detail: 'project_not_found' }, 'project_not_found'),
      'Choose an available Project and try again.'],
    [new WorkItemRequestError(422, null, { detail: [{ type: 'string_too_long', loc: ['body', 'title'],
      msg: 'String should have at most 512 characters', input: 'x' }] }, 'String should have at most 512 characters'),
    'Cowork can’t add this to-do as written. Check its title, then add it again.'],
    [new WorkItemRequestError(422, 'refusal_detail', { detail: 'refusal_detail' }, 'refusal_detail'),
      'Cowork can’t add this to-do as written. Check it, then add it again.'],
  ])('says what to change for a refusal a retry would repeat (%#)', async (refusal, line) => {
    const user = userEvent.setup();
    vi.mocked(captureTodo).mockRejectedValueOnce(refusal);
    show();
    act(() => openCapture());
    await user.type(title(), 'Fix the export{Enter}');
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(line);
    expect(title()).toHaveValue('Fix the export');
  });

  it('says a capture failed and keeps the box open for Add again', async () => {
    const user = userEvent.setup();
    vi.mocked(captureTodo).mockRejectedValueOnce(new Error('offline'));
    show();
    act(() => openCapture());
    await user.type(title(), 'Fix the export{Enter}');
    expect(await within(dialog()).findByRole('alert'))
      .toHaveTextContent('Couldn’t add the to-do. Your text is still here, so you can try Add again.');
    expect(title()).toHaveValue('Fix the export');
  });
});

describe('Capture across midnight', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('reads tomorrow from the clock at Add, so a box open across midnight means the day after the add', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 14, 23, 59, 50));
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await user.type(title(), 'Rotate the deploy key tomorrow');
    vi.setSystemTime(new Date(2026, 11, 15, 0, 0, 10));
    await user.keyboard('{Enter}');
    expect(captureTodo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'Rotate the deploy key', due: '2026-12-16' }));
  });
});

describe('the To-do added toast', () => {
  async function add() {
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await user.type(title(), 'Run the login test 50 times before review{Enter}');
    expect(await screen.findByText('To-do added: Run the login test 50 times before review')).toBeInTheDocument();
    return user;
  }

  it('opens the to-do’s page with Open', async () => {
    const user = await add();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(onOpenItem).toHaveBeenCalledExactlyOnceWith(TODO_ID);
    expect(deleteTodo).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('To-do added: Run the login test 50 times before review')).toBeNull());
  });

  it('removes the to-do with Undo, and clears a Start tab draft that would start it', async () => {
    vi.mocked(deleteTodo).mockResolvedValue(undefined);
    const user = await add();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(deleteTodo).toHaveBeenCalledExactlyOnceWith(TODO_ID);
    await waitFor(() => expect(forgetTodoStart).toHaveBeenCalledExactlyOnceWith(STORE, TODO_ID));
    expect(onOpenItem).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('To-do added: Run the login test 50 times before review')).toBeNull());
  });

  it('says why Undo kept a to-do the sidecar refuses to remove', async () => {
    vi.mocked(deleteTodo).mockRejectedValue(new WorkItemRequestError(409, 'not_removable', null, 'not_removable'));
    const user = await add();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('This to-do changed since you added it, so it stays.')).toBeInTheDocument();
    expect(forgetTodoStart).not.toHaveBeenCalled();
  });

  it('says Undo failed when the delete fails for another reason', async () => {
    vi.mocked(deleteTodo).mockRejectedValue(new Error('offline'));
    const user = await add();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Couldn’t undo. The to-do is still in the Inbox.')).toBeInTheDocument();
  });
});
