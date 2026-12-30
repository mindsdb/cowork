import { useState } from 'react';
import { CHORD_PLATFORMS, runOn } from '../../../../../tests/helpers/chordPlatforms';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkItemActionsProvider, type WorkItemActions } from '../keys/workItemActions';
import { patchWorkItem } from '../workItems';
import { InboxSidebarSection } from './InboxSidebarSection';
import { WorkItemsList } from './WorkItemsList';
import { ask, fourGroups, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxSnapshot } from './inboxModel';
import type { FactoryInbox } from './useFactoryInbox';

vi.mock('../workItems', () => ({ patchWorkItem: vi.fn() }));

function inbox(data = fourGroups()): FactoryInbox {
  const entries = buildEntries(data);
  return {
    chips: [], setChips: vi.fn(), openAskCount: data.open_asks.length, newAskCount: 0, markAsksSeen: vi.fn(), showNotification: vi.fn(), markRead: vi.fn(),
    entries, latest: entries, asks: data.open_asks, answer: vi.fn(), undoRuleSave: vi.fn(), pendingUpdates: 0, applyUpdates: vi.fn(), showItem: vi.fn(), showAdded: vi.fn(), showList: vi.fn(), showTab: vi.fn(),
    pendingMoves: { moves: new Map(), stopping: new Set() }, moveItems: vi.fn(), clearMoves: vi.fn(),
    windowAsks: { asks: data.open_asks, answer: vi.fn(), undoRuleSave: vi.fn(), error: false, snapshot: data, subscribeStoreMoved: vi.fn(() => () => {}), followPart: vi.fn(() => () => {}) },
    load: { snapshot: data, stale: false, failed: false, live: true, loading: false, syncedAt: null, retry: vi.fn() }, listSnapshot: data, listRestored: false,
    view: { kind: 'list', tab: 'open' }, releaseList: vi.fn(),
    holdHandlers: (list: string) => ({ onFocus: vi.fn(), onBlur: vi.fn(), onPointerEnter: vi.fn(), onPointerLeave: vi.fn(), 'data-factory-hold': list }),
  };
}

function list(model: FactoryInbox, actions: WorkItemActions = {}) {
  return <WorkItemActionsProvider value={actions}><WorkItemsList inbox={model} /></WorkItemActionsProvider>;
}

function row(name: string | RegExp, scope: HTMLElement = document.body) {
  return within(scope).getByRole('button', { name }).closest<HTMLElement>('[data-work-item-id]')!;
}

function press(key: string, modifiers: KeyboardEventInit = {}) {
  fireEvent.keyDown(document.activeElement!, { key, ...modifiers });
}

describe('Factory work item list shortcuts', () => {
  it.each(['Open', 'Close', 'Drop'])('targets the right-clicked row for %s while another item is open', async action => {
    const model = inbox();
    const close = vi.fn();
    const drop = vi.fn();
    render(<WorkItemActionsProvider value={{ close, drop }}>
      <InboxSidebarSection inbox={model} active envLines={[]} selection={{ workItemId: workItemUuid(3) }} />
    </WorkItemActionsProvider>);
    fireEvent.contextMenu(screen.getByRole('button', { name: /B runs/ }));
    expect(model.showItem).not.toHaveBeenCalled();
    const menu = screen.getByRole('menu', { name: 'B runs' });
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(3);
    await userEvent.click(within(menu).getByRole('menuitem', { name: new RegExp('^' + action) }));
    if (action === 'Open') expect(model.showItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(2));
    else {
      expect(action === 'Close' ? close : drop).toHaveBeenCalledExactlyOnceWith([workItemUuid(2)]);
      expect(model.showItem).not.toHaveBeenCalled();
    }
  });

  it('dismisses the menu when its row disappears, including after Undo restores the row', () => {
    const data = fourGroups();
    const section = (state: InboxSnapshot) => <InboxSidebarSection inbox={inbox(state)} active envLines={[]} />;
    const view = render(section(data));
    fireEvent.contextMenu(screen.getByRole('button', { name: /B runs/ }));
    expect(screen.getByRole('menu', { name: 'B runs' })).toBeInTheDocument();
    view.rerender(section({ ...data, work_items: data.work_items.filter(item => item.id !== workItemUuid(2)) }));
    expect(screen.queryByRole('menu')).toBeNull();
    view.rerender(section(data));
    expect(screen.getByRole('button', { name: /B runs/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('offers only Open and Drop on a draft to-do and disables Drop while reconnecting', () => {
    const data = fourGroups();
    data.work_items[3].item_type = 'todo';
    const model = inbox(data);
    model.load.live = false;
    render(<WorkItemActionsProvider value={{ close: vi.fn(), drop: vi.fn() }}>
      <InboxSidebarSection inbox={model} active envLines={[]} />
    </WorkItemActionsProvider>);
    fireEvent.contextMenu(screen.getByRole('button', { name: /D to-do/ }));
    const menu = within(screen.getByRole('menu', { name: 'D to-do' }));
    expect(menu.getAllByRole('menuitem')).toHaveLength(2);
    expect(menu.getByRole('menuitem', { name: 'Open' })).not.toHaveAttribute('aria-disabled', 'true');
    expect(menu.getByRole('menuitem', { name: /^Drop/ })).toHaveAttribute('aria-disabled', 'true');
  });

  it('moves keyboard focus across visible groups, skips folded rows, and opens by ID', async () => {
    const model = inbox();
    render(<InboxSidebarSection inbox={model} active envLines={[]} />);
    await userEvent.click(screen.getByRole('button', { name: /^In progress\s*1$/ }));
    const first = screen.getByRole('button', { name: /A asks/ });
    first.focus();
    press('j');
    expect(document.activeElement).toHaveAttribute('data-work-item-id', workItemUuid(3));
    press('k');
    expect(document.activeElement).toHaveAttribute('data-work-item-id', workItemUuid(1));
    press('Enter');
    expect(model.showItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(1));
  });

  it('opens a to-do’s row as a to-do, from a click or Enter, in the list and the side bar', async () => {
    const data = fourGroups();
    data.work_items[3].item_type = 'todo';
    const model = inbox(data);
    const view = render(list(model));
    await userEvent.click(row('D to-do'));
    expect(model.showItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4));
    row('D to-do').focus();
    press('Enter');
    expect(model.showItem).toHaveBeenLastCalledWith(workItemUuid(4));
    expect(model.showItem).toHaveBeenCalledTimes(2);
    view.unmount();
    render(<InboxSidebarSection inbox={model} active envLines={[]} />);
    await userEvent.click(screen.getByRole('button', { name: /D to-do/ }));
    expect(model.showItem).toHaveBeenNthCalledWith(3, workItemUuid(4));
  });

  it('sends the focused ID to Drop when the list order changes, and the selected IDs in the new order', () => {
    const model = inbox();
    const drop = vi.fn();
    const { rerender } = render(list(model, { drop }));
    const second = row('B runs');
    second.focus();
    expect(second).toHaveFocus();
    // B gets an ask and Urgent, so it moves into Needs you above A.
    const data = fourGroups();
    data.open_asks.push(ask('new-ask', { session_id: 'b1' }));
    data.work_items[1].priority = 1;
    rerender(list({ ...inbox(data), pendingUpdates: 1 }, { drop }));
    press('x');
    expect(drop).toHaveBeenCalledExactlyOnceWith([workItemUuid(2)]);
    press('J', { shiftKey: true });
    press('x');
    expect(drop).toHaveBeenLastCalledWith([workItemUuid(2), workItemUuid(1)]);
  });

  it('disables Close for the whole mixed selection, toolbar and keys, while a Draft work item is in it', () => {
    const close = vi.fn(), drop = vi.fn();
    render(list(inbox(fourGroups()), { close, drop }));
    row('B runs').focus();
    press('a', { ctrlKey: true });
    const bar = within(screen.getByRole('group', { name: '4 selected' }));
    expect(bar.getByRole('button', { name: /^Close/ })).toBeDisabled();
    expect(bar.getByRole('button', { name: /^Close/ })).toHaveAttribute('title', 'Close is unavailable for D to-do.');
    expect(bar.getByRole('button', { name: /^Drop/ })).toBeEnabled();
    expect(screen.getByText('Close is unavailable for D to-do.')).toHaveAttribute('role', 'status');
    press('e');
    expect(close).not.toHaveBeenCalled();
    press('x');
    expect(drop).toHaveBeenCalledOnce();
  });

  it('moves a Draft to-do with the rest of the selection, since a to-do closes and drops from Draft', () => {
    const data = fourGroups();
    data.work_items[3].item_type = 'todo';
    const close = vi.fn(), drop = vi.fn();
    render(list(inbox(data), { close, drop }));
    row('B runs').focus();
    press('a', { ctrlKey: true });
    const bar = within(screen.getByRole('group', { name: '4 selected' }));
    expect(bar.getByRole('button', { name: /^Close/ })).toBeEnabled();
    expect(bar.getByRole('button', { name: /^Drop/ })).toBeEnabled();
    expect(screen.queryByRole('status')).toBeNull();
    press('e');
    expect(close).toHaveBeenCalledOnce();
    expect(close.mock.calls[0][0]).toHaveLength(4);
  });

  it('names Close Mark done when every selected item is a to-do, and keeps Close for a mixed selection', () => {
    const data = fourGroups();
    data.work_items[3].item_type = 'todo';
    data.work_items.push(workItem(5, { title: 'E to-do', item_type: 'todo', state: 'draft', flow_step: 'start_work', agent_step: null, work_kind: null }));
    const close = vi.fn();
    render(list(inbox(data), { close, drop: vi.fn() }));
    row('D to-do').focus();
    press('J', { shiftKey: true });
    const bar = within(screen.getByRole('group', { name: '2 selected' }));
    expect(bar.getByRole('button', { name: 'Mark done' })).toHaveTextContent('Mark done (E)');
    expect(bar.queryByRole('button', { name: /^Close/ })).toBeNull();
    press('e');
    expect(close).toHaveBeenCalledExactlyOnceWith([workItemUuid(4), workItemUuid(5)]);
    press('a', { ctrlKey: true });
    const all = within(screen.getByRole('group', { name: '5 selected' }));
    expect(all.getByRole('button', { name: 'Close' })).toHaveTextContent('Close (E)');
    expect(all.queryByRole('button', { name: 'Mark done' })).toBeNull();
  });

  it('skips Z on a closed work item, and turns Remind me later off for a selection that holds one', () => {
    const data = fourGroups();
    data.work_items.push(workItem(5, { title: 'E done', state: 'done', closed_reason: 'done' }));
    const model = inbox(data);
    model.view = { kind: 'list', tab: 'all' };
    const remind = vi.fn();
    render(list(model, { remind }));
    row('E done').focus();
    press('z');
    expect(remind).not.toHaveBeenCalled();
    press('a', { ctrlKey: true });
    const bar = within(screen.getByRole('group', { name: '5 selected' }));
    expect(bar.getByRole('button', { name: /Remind me later/ })).toBeDisabled();
    expect(bar.getByRole('button', { name: /Remind me later/ })).toHaveAttribute('title', 'Remind me later is unavailable for E done.');
    press('z');
    expect(remind).not.toHaveBeenCalled();
    press('Escape');
    row('B runs').focus();
    press('z');
    expect(remind).toHaveBeenCalledExactlyOnceWith([workItemUuid(2)]);
  });

  it('restores focus by ID after React remounts a sidebar row in another group', () => {
    const drop = vi.fn();
    const side = (state: InboxSnapshot) => <WorkItemActionsProvider value={{ drop }}>
      <InboxSidebarSection inbox={inbox(state)} active envLines={[]} />
    </WorkItemActionsProvider>;
    const { rerender } = render(side(fourGroups()));
    const previous = screen.getByRole('button', { name: /B runs/ });
    previous.focus();
    const changed = fourGroups();
    changed.open_asks.push(ask('new-ask', { session_id: 'b1' }));
    rerender(side(changed));
    expect(previous).not.toBeInTheDocument();
    const newGroup = screen.getByRole('list', { name: 'Needs you' });
    const current = within(newGroup).getByRole('button', { name: /B runs/ }).closest('[data-work-item-id]');
    expect(current).toHaveFocus();
    press('x');
    expect(drop).toHaveBeenCalledExactlyOnceWith([workItemUuid(2)]);
  });

  it('resumes navigation from the same ID after a select-all or toolbar control has focus', () => {
    const model = inbox();
    const drop = vi.fn();
    render(list(model, { drop }));
    row('B runs').focus();
    press('a', { ctrlKey: true });
    const selectAll = screen.getByRole('checkbox', { name: '4 of 4 selected' });
    selectAll.focus();
    press('x');
    expect(drop).toHaveBeenCalledExactlyOnceWith([workItemUuid(1), workItemUuid(2), workItemUuid(3), workItemUuid(4)]);
    const button = within(screen.getByRole('group', { name: '4 selected' })).getByRole('button', { name: /^Drop/ });
    button.focus();
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
    expect(model.showItem).not.toHaveBeenCalled();
    press('j');
    expect(row('C stopped')).toHaveFocus();
  });

  it('dismisses an old selection when the sidebar gains focus, even through another control', async () => {
    const model = inbox();
    render(<><InboxSidebarSection inbox={model} active envLines={[]} /><button>Elsewhere</button>{list(model)}</>);
    const sidebar = screen.getByTestId('factory-inbox-groups');
    const main = screen.getByTestId('factory-work-items');
    fireEvent.click(within(main).getByRole('button', { name: 'B runs' }), { ctrlKey: true });
    expect(within(main).getByRole('group', { name: '1 selected' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Elsewhere' }));
    await userEvent.click(row(/B runs/, sidebar));
    expect(row(/B runs/, sidebar)).toHaveFocus();
    expect(within(main).queryByRole('group', { name: '1 selected' })).toBeNull();
    expect(within(sidebar).queryByRole('group', { name: /selected/ })).toBeNull();
  });

  it('keeps the sidebar a list to move through and open, with no selection of its own', () => {
    const model = inbox();
    const drop = vi.fn();
    render(<WorkItemActionsProvider value={{ drop }}>
      <InboxSidebarSection inbox={model} active envLines={[]} keysActive />
    </WorkItemActionsProvider>);
    const sidebar = screen.getByTestId('factory-inbox-groups');
    expect(within(sidebar).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(sidebar).queryByText(/of \d+ selected/)).toBeNull();
    fireEvent.click(row(/A asks/, sidebar));
    fireEvent.click(screen.getByRole('button', { name: /B runs/ }), { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: /D to-do/ }), { shiftKey: true });
    expect(model.showItem).toHaveBeenNthCalledWith(1, workItemUuid(2));
    expect(model.showItem).toHaveBeenLastCalledWith(workItemUuid(4));
    row(/A asks/, sidebar).focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'J', shiftKey: true })).toBe(true);
    expect(row(/A asks/, sidebar)).toHaveFocus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'a', ctrlKey: true })).toBe(false);
    expect(within(sidebar).queryByRole('group', { name: /selected/ })).toBeNull();
    expect(within(sidebar).queryAllByRole('checkbox')).toHaveLength(0);
    press('j');
    expect(row(/B runs/, sidebar)).toHaveFocus();
    press('k');
    expect(row(/A asks/, sidebar)).toHaveFocus();
    press('x');
    expect(drop).toHaveBeenCalledExactlyOnceWith([workItemUuid(1)]);
    vi.mocked(model.showItem).mockClear();
    press('Enter');
    expect(model.showItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(1));
  });

  it('supports keyboard ranges, toggles, Shift-click, select all, and Escape without opening a row', () => {
    const model = inbox();
    const drop = vi.fn();
    render(list(model, { drop }));
    row('A asks').focus();
    press('J', { shiftKey: true });
    press('J', { shiftKey: true });
    expect(screen.getByRole('group', { name: '3 selected' })).toBeVisible();
    press('x');
    expect(drop).toHaveBeenCalledExactlyOnceWith([workItemUuid(1), workItemUuid(2), workItemUuid(3)]);
    press('Escape');
    expect(screen.queryByRole('group', { name: '3 selected' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'B runs' }), { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'D to-do' }), { shiftKey: true });
    press('x');
    expect(drop).toHaveBeenLastCalledWith([workItemUuid(2), workItemUuid(3), workItemUuid(4)]);
    press('a', { ctrlKey: true });
    press('a', { ctrlKey: true });
    press('x');
    expect(drop).toHaveBeenLastCalledWith([workItemUuid(1), workItemUuid(2), workItemUuid(3), workItemUuid(4)]);
    expect(model.showItem).not.toHaveBeenCalled();
  });

  it('forgets rows that leave the list and starts fresh when an epoch changes', () => {
    const initial = inbox();
    const drop = vi.fn();
    const { rerender } = render(list(initial, { drop }));
    row('B runs').focus();
    press('a', { ctrlKey: true });
    const data = fourGroups();
    data.work_items = data.work_items.filter(item => item.id !== workItemUuid(2));
    rerender(list(inbox(data), { drop }));
    rerender(list(initial, { drop }));
    expect(screen.getByRole('group', { name: '3 selected' })).toBeVisible();
    expect(within(row('B runs')).getByRole('checkbox')).not.toBeChecked();
    rerender(list(inbox({ ...fourGroups(), epoch: 2 }), { drop }));
    expect(screen.queryByRole('group', { name: '3 selected' })).toBeNull();
  });

  it('names a failed priority change by its short ID once its work item leaves the list', async () => {
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('offline'));
    const user = userEvent.setup();
    const { rerender } = render(list(inbox()));
    fireEvent.click(screen.getByRole('button', { name: 'B runs' }), { ctrlKey: true });
    await user.click(screen.getByRole('button', { name: 'Priority' }));
    await user.click(await screen.findByRole('menuitem', { name: 'High' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t update B runs.');
    // The failure line outlasts the selection, so it can name an item the rows no longer hold.
    const data = fourGroups();
    data.work_items = data.work_items.filter(item => item.id !== workItemUuid(2));
    rerender(list(inbox(data)));
    expect(screen.queryByRole('group', { name: /selected/ })).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t update 00000002.');
    expect(screen.getByRole('alert')).not.toHaveTextContent(workItemUuid(2));
  });

  it('routes a single to-do and a regular item to their respective actions, and leaves reserved chords alone', () => {
    const data = fourGroups();
    data.work_items[3].item_type = 'todo';
    const model = inbox(data);
    const actions = { close: vi.fn(), markDone: vi.fn(), remind: vi.fn(), search: vi.fn() };
    render(list(model, actions));
    row('D to-do').focus();
    press('e');
    expect(actions.markDone).toHaveBeenCalledExactlyOnceWith(workItemUuid(4));
    row('B runs').focus();
    press('e');
    press('z');
    press('/');
    expect(actions.close).toHaveBeenCalledExactlyOnceWith([workItemUuid(2)]);
    expect(actions.remind).toHaveBeenCalledExactlyOnceWith([workItemUuid(2)]);
    expect(actions.search).toHaveBeenCalledOnce();
    for (const key of ['b', 'k', 'n']) {
      expect(fireEvent.keyDown(document.activeElement!, { key, ctrlKey: true })).toBe(true);
    }
    expect(row('B runs')).toHaveFocus();
  });

  it('focuses the supplied search box and leaves typing to the focused field', async () => {
    const model = inbox();
    render(<>
      <input aria-label="Search work items" />
      {list(model, { search: () => screen.getByRole('textbox').focus() })}
    </>);
    row('A asks').focus();
    press('/');
    const field = screen.getByRole('textbox');
    expect(field).toHaveFocus();
    await userEvent.keyboard('jx');
    expect(field).toHaveValue('jx');
    expect(model.showItem).not.toHaveBeenCalled();
  });

  it('keeps unwired owner shortcuts inert and leaves their entries off the selection bar', () => {
    render(list(inbox()));
    row('B runs').focus();
    for (const key of ['e', 'x', 'z', '/', 's', 'F2', 'p', 'd']) {
      expect(fireEvent.keyDown(document.activeElement!, { key })).toBe(true);
      expect(row('B runs')).toHaveFocus();
    }
    press('a', { ctrlKey: true });
    const bar = screen.getByRole('group', { name: '4 selected' });
    expect(within(bar).queryByRole('button', { name: /^(Combine|Remind me later|Close|Drop)/ })).toBeNull();
  });

  it('offers one Undo after a bulk Drop and passes all selected IDs once', async () => {
    const called = vi.fn();
    function DropFixture() {
      const [items, setItems] = useState<InboxSnapshot>(fourGroups);
      const [saved, setSaved] = useState<InboxSnapshot | null>(null);
      return <>
        {list(inbox(items), { drop: ids => {
          called(ids);
          setSaved(items);
          setItems({ ...items, work_items: items.work_items.filter(item => !ids.includes(item.id)) });
        } })}
        {saved && <button onClick={() => { setItems(saved); setSaved(null); }}>Undo</button>}
      </>;
    }
    render(<DropFixture />);
    fireEvent.click(screen.getByRole('button', { name: 'A asks' }), { ctrlKey: true });
    for (const title of ['B runs', 'C stopped']) await userEvent.click(within(row(title)).getByRole('checkbox'));
    press('x');
    expect(called).toHaveBeenCalledExactlyOnceWith([workItemUuid(1), workItemUuid(2), workItemUuid(3)]);
    expect(screen.queryByRole('button', { name: 'B runs' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    for (const title of ['A asks', 'B runs', 'C stopped']) expect(row(title)).toBeVisible();
    expect(screen.queryByRole('group', { name: '3 selected' })).toBeNull();
  });

  it('allows forward and backward tabbing between select-all and the first row', async () => {
    const user = userEvent.setup();
    render(list(inbox()));
    fireEvent.click(screen.getByRole('button', { name: 'B runs' }), { ctrlKey: true });
    const selected = screen.getByRole('checkbox', { name: '1 of 4 selected' });
    const first = within(row('A asks')).getByRole('checkbox');
    const needsYou = screen.getByRole('button', { name: /^Needs you/ });
    first.focus();
    await user.tab({ shift: true });
    expect(needsYou).toHaveFocus();
    await user.tab({ shift: true });
    expect(selected).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(first).toHaveFocus();
  });

  it('keeps separately checked rows when Shift+J extends the selection', async () => {
    const drop = vi.fn();
    render(list(inbox(), { drop }));
    fireEvent.click(screen.getByRole('button', { name: 'A asks' }), { ctrlKey: true });
    await userEvent.click(within(row('C stopped')).getByRole('checkbox'));
    press('J', { shiftKey: true });
    press('x');
    expect(drop).toHaveBeenCalledExactlyOnceWith([workItemUuid(1), workItemUuid(3), workItemUuid(4)]);
  });

  it('accepts slash typed with Shift and ignores it while search is unavailable', () => {
    const search = vi.fn();
    const model = inbox();
    const view = render(list(model));
    row('A asks').focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: '/', shiftKey: true })).toBe(true);
    view.rerender(list(model, { search }));
    press('/', { shiftKey: true });
    expect(search).toHaveBeenCalledOnce();
  });

  it('returns to neutral list focus after the focused toolbar control disappears', () => {
    const drop = vi.fn();
    render(list(inbox(), { drop }));
    document.querySelector<HTMLElement>('[data-work-item-list-focus]')!.focus();
    press('a', { ctrlKey: true });
    expect(screen.getByRole('checkbox', { name: '4 of 4 selected' })).toBeChecked();
    screen.getByRole('button', { name: 'Priority' }).focus();
    press('Escape');
    press('x');
    expect(drop).not.toHaveBeenCalled();
    press('j');
    expect(row('A asks')).toHaveFocus();
  });

  it('gives the focus back to a row that left the list and came back, once the focus returns from outside the list', () => {
    const view = render(list(inbox()));
    row('B runs').focus();
    const without = fourGroups();
    without.work_items = without.work_items.filter(item => item.id !== workItemUuid(2));
    /* A Close's move takes the row out at the click, and the confirm takes the focus. */
    view.rerender(list(inbox(without)));
    const outside = document.createElement('button');
    document.body.append(outside);
    act(() => outside.focus());
    /* The confirm puts the row back as it opens, and its Cancel gives the focus back to the list. */
    view.rerender(list(inbox()));
    act(() => document.querySelector<HTMLElement>('[data-work-item-list-focus]')!.focus());
    expect(row('B runs')).toHaveFocus();
    outside.remove();
  });

  it('lets the user pick the next row when the focused one disappears', () => {
    const drop = vi.fn();
    const view = render(list(inbox(), { drop }));
    row('B runs').focus();
    const next = fourGroups();
    next.work_items = next.work_items.filter(item => item.id !== workItemUuid(2));
    view.rerender(list(inbox(next), { drop }));
    press('x');
    expect(drop).not.toHaveBeenCalled();
    press('j');
    expect(row('A asks')).toHaveFocus();
    press('x');
    expect(drop).toHaveBeenCalledExactlyOnceWith([workItemUuid(1)]);
  });

  it('remembers folded groups when shortcuts are disabled', async () => {
    const model = inbox();
    const side = (enabled: boolean) => <InboxSidebarSection inbox={model} active envLines={[]} keysActive={enabled} />;
    const view = render(side(true));
    const group = screen.getByRole('button', { name: /^In progress\s*1$/ });
    await userEvent.click(group);
    view.rerender(side(false));
    view.rerender(side(true));
    expect(screen.getByRole('button', { name: /^In progress\s*1$/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('repeats plain navigation while selecting and dropping require a new press', () => {
    const drop = vi.fn();
    render(list(inbox(), { drop }));
    row('A asks').focus();
    press('j');
    press('j', { repeat: true });
    expect(row('C stopped')).toHaveFocus();
    press('k', { repeat: true });
    expect(row('B runs')).toHaveFocus();
    press('J', { shiftKey: true, repeat: true });
    press('x', { repeat: true });
    expect(row('B runs')).toHaveFocus();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(drop).not.toHaveBeenCalled();
  });

  it('shows no checkbox column or selection line until a row is selected', () => {
    render(list(inbox()));
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByText(/of 4 selected/)).toBeNull();
    for (const title of ['A asks', 'B runs', 'C stopped', 'D to-do']) {
      expect(within(row(title)).getByRole('img', { name: /Urgent|High|Medium|Low|No priority/ })).toBeVisible();
    }
  });

  it.each([
    ['Ctrl-click', () => fireEvent.click(screen.getByRole('button', { name: 'B runs' }), { ctrlKey: true }), 1],
    ['Shift-click', () => {
      row('A asks').focus();
      const end = screen.getByRole('button', { name: 'C stopped' });
      fireEvent.mouseDown(end, { shiftKey: true });
      fireEvent.click(end, { shiftKey: true });
    }, 3],
    ['Shift+J', () => {
      row('A asks').focus();
      press('J', { shiftKey: true });
    }, 2],
    ['Ctrl+A', () => {
      row('A asks').focus();
      press('a', { ctrlKey: true });
    }, 4],
  ])('shows the checkboxes and the selection line after %s, and hides them on Escape', (_name, select, count) => {
    render(list(inbox()));
    select();
    expect(screen.getByRole('checkbox', { name: `${count} of 4 selected` })).toBeVisible();
    for (const title of ['A asks', 'B runs', 'C stopped', 'D to-do']) expect(within(row(title)).getByRole('checkbox')).toBeVisible();
    press('Escape');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByText(/of 4 selected/)).toBeNull();
  });

  it.each(CHORD_PLATFORMS)('selects a row on a click, and every row on A, with the shortcut key of $name alone', platform => {
    runOn(platform);
    render(list(inbox()));
    const bRuns = screen.getByRole('button', { name: 'B runs' });
    fireEvent.click(bRuns, platform.otherChord);
    row('A asks').focus();
    press('a', platform.otherChord);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    fireEvent.click(bRuns, platform.chord);
    expect(screen.getByRole('checkbox', { name: '1 of 4 selected' })).toBeVisible();
    press('a', platform.chord);
    expect(screen.getByRole('checkbox', { name: '4 of 4 selected' })).toBeVisible();
    /* J with a shortcut key held moves nowhere. */
    row('A asks').focus();
    press('j', platform.chord);
    press('j', platform.otherChord);
    expect(row('A asks')).toHaveFocus();
  });

  it('hides the checkboxes again when Clear the selection is clicked', async () => {
    render(list(inbox()));
    fireEvent.click(screen.getByRole('button', { name: 'B runs' }), { ctrlKey: true });
    await userEvent.click(screen.getByRole('button', { name: 'Clear the selection' }));
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('group', { name: '1 selected' })).toBeNull();
  });

  it('keeps focus on the row when the checkboxes arrive, and returns it there when a focused checkbox leaves', async () => {
    render(list(inbox()));
    row('B runs').focus();
    press('J', { shiftKey: true });
    expect(row('C stopped')).toHaveFocus();
    expect(within(row('C stopped')).getByRole('checkbox')).toBeChecked();
    press('Escape');
    fireEvent.click(screen.getByRole('button', { name: 'B runs' }), { ctrlKey: true });
    expect(row('B runs')).toHaveFocus();
    const box = within(row('B runs')).getByRole('checkbox');
    await userEvent.click(box);
    expect(box).not.toBeInTheDocument();
    expect(row('B runs')).toHaveFocus();
  });

  it('leaves a visible sidebar on an ordinary Cowork route alone', () => {
    const drop = vi.fn();
    const model = inbox();
    render(<WorkItemActionsProvider value={{ drop }}>
      <InboxSidebarSection inbox={model} active={false} envLines={[]} />
    </WorkItemActionsProvider>);
    const button = screen.getByRole('button', { name: /B runs/ });
    button.focus();
    press('j');
    press('x');
    expect(button).toHaveFocus();
    expect(drop).not.toHaveBeenCalled();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });
});

describe('the work items list notice', () => {
  it('shows above the pills, with the stale bar and the children inside the tab panel', () => {
    const model = inbox();
    const stale = { ...model, load: { ...model.load, stale: true, live: false, syncedAt: Date.now() } };
    render(<WorkItemActionsProvider value={{}}>
      <WorkItemsList inbox={stale} notice={<section aria-label="Notice" />}><p>Below the rows</p></WorkItemsList>
    </WorkItemActionsProvider>);
    const notice = screen.getByRole('region', { name: 'Notice' });
    expect(screen.getByTestId('factory-work-items').firstElementChild).toBe(notice);
    expect(screen.getByRole('tabpanel')).toContainElement(screen.getByRole('status'));
    expect(notice.compareDocumentPosition(screen.getByRole('tablist')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('tabpanel')).not.toContainElement(notice);
    expect(screen.getByRole('tabpanel')).toContainElement(screen.getByText('Below the rows'));
  });
});

/* NOW is Friday 4 December 2026 at noon. */
describe('the rows’ times', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('lets the Done row’s Reopen button handle Enter without opening the page', async () => {
    const finished = '2026-11-22T12:00:00Z';
    const model = inbox(snapshot({ work_items: [workItem(12, { state: 'done', closed_reason: 'done', finished_at: finished })] }));
    model.view = { kind: 'list', tab: 'done' };
    const reopen = vi.fn();
    render(list(model, { reopen }));
    expect(screen.getByText('Nov 22')).toBeVisible();
    screen.getByRole('button', { name: 'Reopen' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(reopen).toHaveBeenCalledExactlyOnceWith(workItemUuid(12));
    expect(model.showItem).not.toHaveBeenCalled();
  });

  it('gives each side bar row’s time, a to-do’s words too, the full date and time on hover', () => {
    render(<InboxSidebarSection inbox={inbox()} active envLines={[]} />);
    const time = (name: RegExp) => row(name).querySelector('.factory-time');
    const value = (name: RegExp) => time(name)?.querySelector(':scope > span[aria-hidden="true"]');
    expect(value(/A asks/)).toHaveTextContent(/^2 min$/);
    expect(time(/A asks/)?.getAttribute('title')).toMatch(/^Friday, December 4, 2026(?:,| at) 11:58\sAM$/);
    expect(value(/C stopped/)).toHaveTextContent(/^today, 10:30\sAM$/);
    expect(time(/C stopped/)?.getAttribute('title')).toMatch(/^Friday, December 4, 2026(?:,| at) 10:30\sAM$/);
    expect(time(/D to-do/)).toHaveTextContent(/^added today, 2:00\sAM$/);
    expect(time(/D to-do/)?.getAttribute('title')).toMatch(/^Friday, December 4, 2026(?:,| at) 2:00\sAM$/);
  });
});
