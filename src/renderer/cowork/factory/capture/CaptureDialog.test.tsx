import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { TODO_TEXT_MAX, TODO_TITLE_MAX } from '../../../../shared/factory-contract';
import { ToastProvider } from '../../components/ui/Toast';
import { usesMacShortcuts } from '../../lib/shortcutLabel';
import { calendarDate } from '../inbox/inboxLabels';
import { answeredWorkItem, workItemUuid } from '../inbox/inboxFixtures';
import { readPage, type PageDetail } from '../library/pages';
import { captureTodo, deleteTodo, WorkItemRequestError, type WorkItem } from '../workItems';
import { CaptureDialog } from './CaptureDialog';
import { host as platformHost } from '../../../platform/host';
import { fakeFactoryAccount } from '../../../../../tests/helpers/factoryAccount';
import { openCapture, readCaptureDraft } from './captureStore';
import { readCoordinator } from '../coordinator/coordinatorApi';
import { askCoordinator } from '../coordinator/askCoordinator';
import { readWorkSettings } from '../work/workSettings';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { agent, snapshot } from '../inbox/inboxFixtures';
import type { FactoryCoordinatorSession } from '../../../../shared/factory-contract';
import type { InboxSnapshot } from '../inbox/inboxModel';

vi.mock('../workItems', async importActual => ({
  ...await importActual<typeof import('../workItems')>(), captureTodo: vi.fn(), deleteTodo: vi.fn(),
}));
vi.mock('../library/pages', async importActual => ({
  ...await importActual<typeof import('../library/pages')>(), readPage: vi.fn(),
}));
const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn(() => true) }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../coordinator/coordinatorApi', () => ({ readCoordinator: vi.fn(), startCoordinator: vi.fn() }));
vi.mock('../work/workSettings', async importActual => ({
  ...await importActual<typeof import('../work/workSettings')>(), readWorkSettings: vi.fn(),
}));
vi.mock('../coordinator/askCoordinator', async importActual => ({
  ...await importActual<typeof import('../coordinator/askCoordinator')>(), askCoordinator: vi.fn(),
}));

const general = { id: 'p-general', name: '_general-1', display_label: 'general' };
const web = { id: 'p-web', name: 'web-app', display_name: 'Web App' };
const STORE = 'user1';
const onOpenItem = vi.fn();
const TODO_ID = workItemUuid(31);

function todo(fields: Partial<WorkItem> = {}): WorkItem {
  return answeredWorkItem(31, { item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, work_kind: null, ...fields });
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
  onOpenItem.mockReset();
  sessionStorage.clear();
  vi.mocked(captureTodo).mockImplementation(async capture => todo({ title: capture.title, project_id: capture.project_id }));
  /* The project has no coordinator unless a test starts one. */
  vi.mocked(readCoordinator).mockReset();
  vi.mocked(readCoordinator).mockResolvedValue({ project_id: general.id, name: 'coord-general', coordinator: null, replies: [], started: [] });
  vi.mocked(readWorkSettings).mockReset();
  vi.mocked(readWorkSettings).mockResolvedValue({ kind: 'settings', settings: { suggest_picks: true, new_work_item_mode: 'manual' } });
  vi.mocked(askCoordinator).mockReset();
  host.supportsHostedClaude.mockReturnValue(true);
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
    expect(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ })).toBeDisabled();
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
    expect(onOpenItem).not.toHaveBeenCalled();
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
    await userEvent.setup().click(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ }));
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
    await user.click(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ }));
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

  it('adds the to-do and opens its page with ⌘↵, and starts nothing', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await user.type(title(), 'Fix the flaky login test');
    await user.keyboard(command());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledExactlyOnceWith(TODO_ID, 'Fix the flaky login test'));
    expect(captureTodo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'Fix the flaky login test', project_id: general.id }));
    expect(captureBox()).toBeNull();
    expect(await screen.findByText('To-do added: Fix the flaky login test')).toBeInTheDocument();
  });

  it("puts the focus on the opened to-do's card, whose Start ⌘↵ then presses", async () => {
    const user = userEvent.setup();
    show();
    onOpenItem.mockImplementation((id: string) => {
      const card = document.body.appendChild(document.createElement('section'));
      card.tabIndex = -1;
      card.dataset.factoryFirstAgent = id;
      card.checkVisibility = () => true;
      onTestFinished(() => card.remove());
    });
    act(() => openCapture());
    await user.type(title(), 'Fix the flaky login test');
    await user.keyboard(command());
    await waitFor(() => expect(document.querySelector('[data-factory-first-agent]')).toHaveFocus());
  });

  it('holds both buttons and the box while the capture runs', async () => {
    const user = userEvent.setup();
    let answer: (item: WorkItem) => void = () => {};
    vi.mocked(captureTodo).mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    show();
    act(() => openCapture());
    await user.type(title(), 'Fix the export');
    await user.keyboard('{Enter}');
    expect(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ })).toBeDisabled();
    expect(within(dialog()).getByRole('button', { name: /^Add and open/ })).toBeDisabled();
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
    expect(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ })).toBeEnabled();
    await user.click(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ }));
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
    await user.click(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ }));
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
    await user.click(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ }));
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
    await user.click(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ }));
    expect(captureTodo).toHaveBeenLastCalledWith(expect.objectContaining({ quote: 'a'.repeat(TODO_TEXT_MAX - 1) + '😀' }));
  });

  it('sends no origin for an opening whose origin names no source', async () => {
    const user = userEvent.setup();
    show();
    act(() => openCapture({ quote: 'Every failure follows', origin: { page_id: null, session_id: null, url: null, line: 4 } }));
    await user.click(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ }));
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

  /* Desktop main says whether Factory is signed out (useFactoryAccount). A 401
     with either of the sidecar's codes is otherwise a failed add, which Add
     tries again. */
  describe("a 401, with main's word on Factory's account", () => {
    const realRead = platformHost.getFactoryAccountState;
    const realFollow = platformHost.onFactoryAccountChanged;
    afterEach(() => { Object.assign(platformHost, { getFactoryAccountState: realRead, onFactoryAccountChanged: realFollow }); });
    const failed = 'Couldn’t add the to-do. Your text is still here, so you can try Add again.';
    const signIn = 'Sign in to Cowork, then add the to-do again.';

    it.each([
      ['signed in', 'signed_in', 'factory_assertion_required', failed],
      ['signed in', 'signed_in', 'signed_in_account_required', failed],
      ['not known yet', null, 'factory_assertion_required', failed],
      ['not known yet', null, 'signed_in_account_required', failed],
      ['signed out', 'signed_out', 'factory_assertion_required', signIn],
      ['signed out', 'signed_out', 'signed_in_account_required', signIn],
    ] as const)('while the account is %s, says so for %s', async (_case, state, code, line) => {
      const account = fakeFactoryAccount(state);
      Object.assign(platformHost, account.host);
      const user = userEvent.setup();
      vi.mocked(captureTodo).mockRejectedValueOnce(new WorkItemRequestError(401, code, { detail: code }, code));
      show();
      act(() => openCapture());
      await waitFor(() => expect(account.host.getFactoryAccountState).toHaveBeenCalled());
      await act(async () => {});
      await user.type(title(), 'Fix the export{Enter}');
      expect(await within(dialog()).findByRole('alert')).toHaveTextContent(line);
      expect(title()).toHaveValue('Fix the export');
    });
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
    expect(onOpenItem).toHaveBeenCalledExactlyOnceWith(TODO_ID, 'Run the login test 50 times before review');
    expect(deleteTodo).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('To-do added: Run the login test 50 times before review')).toBeNull());
  });

  it('removes the to-do with Undo', async () => {
    vi.mocked(deleteTodo).mockResolvedValue(undefined);
    const user = await add();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(deleteTodo).toHaveBeenCalledExactlyOnceWith(TODO_ID);
    expect(onOpenItem).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('To-do added: Run the login test 50 times before review')).toBeNull());
  });

  it('says why Undo kept a to-do the sidecar refuses to remove', async () => {
    vi.mocked(deleteTodo).mockRejectedValue(new WorkItemRequestError(409, 'not_removable', null, 'not_removable'));
    const user = await add();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('This to-do changed since you added it, so it stays.')).toBeInTheDocument();
  });

  it('says Undo failed when the delete fails for another reason', async () => {
    vi.mocked(deleteTodo).mockRejectedValue(new Error('offline'));
    const user = await add();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Couldn’t undo. The to-do is still in the Inbox.')).toBeInTheDocument();
  });
});

describe('Capture and the project’s coordinator', () => {
  const running: FactoryCoordinatorSession = {
    session_id: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'coord-general', state: 'idle',
    launched_at: '2026-12-13T01:00:00Z', launch_seq: 7, harness: 'claude_code', left_stopped: false,
  };
  const asks = 'Add also asks Coordinator to suggest its kind of work, model and depth.';
  const coordinatorIs = (coordinator: FactoryCoordinatorSession | null) => vi.mocked(readCoordinator).mockResolvedValue({
    project_id: general.id, name: 'coord-general', coordinator, replies: [], started: [],
  });
  const suggestAsk = { sessionId: running.session_id, box: 'coordinator_suggest', workItemId: TODO_ID };
  function showUnder(inbox: InboxSnapshot | null) {
    return render(<ToastProvider><InboxSnapshotProvider value={inbox}>
      <CaptureDialog storeKey={STORE} projects={[general, web]} defaultProjectId={general.id} onOpenItem={onOpenItem} />
    </InboxSnapshotProvider></ToastProvider>);
  }
  const line = () => document.querySelector('.factory-capture__coordinator');

  it('says Add also asks the running coordinator, and Add types the suggest line once with the to-do’s id alone', async () => {
    coordinatorIs(running);
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    expect(await within(dialog()).findByText(asks)).toBeVisible();
    /* Under the buttons, in the box's own flow. */
    expect(dialog().querySelector('.factory-capture__foot')!.compareDocumentPosition(line()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.type(title(), 'Fix the flaky signup test');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(askCoordinator).toHaveBeenCalledExactlyOnceWith(suggestAsk));
    expect(onOpenItem).not.toHaveBeenCalled();
  });

  it('types the same line once for Add and open’s to-do', async () => {
    coordinatorIs(running);
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await within(dialog()).findByText(asks);
    await user.type(title(), 'Bump the lint config');
    await user.keyboard(command());
    await waitFor(() => expect(askCoordinator).toHaveBeenCalledExactlyOnceWith(suggestAsk));
    expect(onOpenItem).toHaveBeenCalledOnce();
  });

  /* The send queue types the ask once the tab's screen shows its input box
     clear, so a Codex tab Cowork watches at telemetry is asked as any other. */
  it('says Add also asks a Codex tab coordinator at telemetry, and types the line', async () => {
    const codex = { ...running, harness: 'codex_tab' as const };
    coordinatorIs(codex);
    const user = userEvent.setup();
    showUnder(snapshot({ sessions: [agent(codex.session_id, null, {
      project_id: general.id, flow_agent: 'coordinator', harness: 'codex_tab', state: 'idle', watch_level: 'telemetry',
    })] }));
    act(() => openCapture());
    expect(await within(dialog()).findByText(asks)).toBeVisible();
    await user.type(title(), 'Fix the flaky signup test');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(askCoordinator).toHaveBeenCalledExactlyOnceWith(suggestAsk));
  });

  it('says so once a coordinator starts while the box is open', async () => {
    coordinatorIs(null);
    const box = (inbox: InboxSnapshot) => <ToastProvider><InboxSnapshotProvider value={inbox}>
      <CaptureDialog storeKey={STORE} projects={[general, web]} defaultProjectId={general.id} onOpenItem={onOpenItem} />
    </InboxSnapshotProvider></ToastProvider>;
    const view = render(box(snapshot({ sessions: [] })));
    act(() => openCapture());
    await waitFor(() => expect(readCoordinator).toHaveBeenCalledOnce());
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
    expect(line()).toBeNull();
    coordinatorIs(running);
    view.rerender(box(snapshot({ sessions: [agent(running.session_id, null, { project_id: general.id, flow_agent: 'coordinator', state: 'idle' })] })));
    expect(await within(dialog()).findByText(asks)).toBeVisible();
  });

  it.each([
    ['the coordinator is Stopped', () => coordinatorIs({ ...running, state: 'stopped' })],
    ['the project has no coordinator running', () => coordinatorIs(null)],
    ['its process failed', () => coordinatorIs({ ...running, state: 'failed' })],
    ['“Suggest each agent’s picks” is off', () => {
      coordinatorIs(running);
      vi.mocked(readWorkSettings).mockResolvedValue({ kind: 'settings', settings: { suggest_picks: false, new_work_item_mode: 'manual' } });
    }],
  ])('shows no line and types nothing when %s', async (_label, arrange) => {
    arrange();
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await waitFor(() => expect(readCoordinator).toHaveBeenCalled());
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
    expect(line()).toBeNull();
    await user.type(title(), 'Rotate the staging deploy key');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(captureTodo).toHaveBeenCalledOnce());
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
    expect(askCoordinator).not.toHaveBeenCalled();
  });

  /* The Library selection's To-do and the tray's Make a to-do open the same box. */
  it.each([
    ['the Library selection’s To-do', { quote: 'run the login test 50 times', origin: { page_id: 'pg_1', session_id: null, url: null, line: 42 } }],
    ['the tray’s Make a to-do', { quote: 'Every failure follows', note: 'Is this only on staging?',
      origin: { page_id: 'pg_1', session_id: null, url: null, line: 7 } }],
  ])('shows the line on a box %s opens, and Add types it once', async (_label, seed) => {
    coordinatorIs(running);
    vi.mocked(readPage).mockResolvedValue(null);
    show();
    act(() => openCapture(seed));
    expect(await within(dialog()).findByText(asks)).toBeVisible();
    await userEvent.setup().click(within(dialog()).getByRole('button', { name: /^Add(?! and open)/ }));
    await waitFor(() => expect(askCoordinator).toHaveBeenCalledExactlyOnceWith(suggestAsk));
  });

  /* Add asks only as the line said, read again at the click. */
  it('types nothing when the coordinator stopped after the line drew', async () => {
    coordinatorIs(running);
    const user = userEvent.setup();
    show();
    act(() => openCapture());
    await within(dialog()).findByText(asks);
    coordinatorIs({ ...running, state: 'stopped' });
    await user.type(title(), 'Fix the flaky signup test');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(captureTodo).toHaveBeenCalledOnce());
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 10); }); });
    expect(askCoordinator).not.toHaveBeenCalled();
  });

  it('types exactly ten lines for ten to-dos added in a row, one per to-do', async () => {
    coordinatorIs(running);
    const user = userEvent.setup();
    show();
    const ids = Array.from({ length: 10 }, (_, index) => `${String(index).padStart(8, '0')}-2e5a-4f93-b1c6-0d7e9a2f4b58`);
    /* A short title for each, so the run types few keys. */
    for (const [index, id] of ids.entries()) {
      vi.mocked(captureTodo).mockResolvedValueOnce(todo({ id, title: 'To-do ' + index }));
      act(() => openCapture());
      await within(dialog()).findByText(asks);
      await user.type(title(), 'To-do ' + index);
      await user.keyboard('{Enter}');
      await waitFor(() => expect(captureBox()).toBeNull());
    }
    await waitFor(() => expect(askCoordinator).toHaveBeenCalledTimes(10));
    expect(vi.mocked(askCoordinator).mock.calls.map(([ask]) => ask.workItemId)).toEqual(ids);
  });
});
