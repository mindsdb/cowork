import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState, type ReactNode } from 'react';
import { Lightbulb } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { host } from '../../../platform/host';
import AppTitlebar from '../../components/AppTitlebar';
import { AppHeaderProvider, AppHeaderScope } from '../../components/appHeader';
import { ToastProvider } from '../../components/ui/Toast';

import { FactoryAskCards } from '../asks/FactoryAskCards';
import { agent, ask, snapshot, workItem } from '../inbox/inboxFixtures';
import { buildEntries, type InboxEntry } from '../inbox/inboxModel';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { FactoryKeysHost } from '../keys/FactoryKeysHost';
import { reportClosingSaveFailure } from '../library/closingSaveFailures';
import { setViewEditSave } from '../library/pageEditSaves';
import { TERMINAL_HEIGHT, terminalHeight } from '../../terminal/panelState';
import { FactoryWorkspace } from './FactoryWorkspace';
import { usePanelLook } from './panelVisible';
import { useWorkspaceTabs } from './useWorkspaceTabs';
import { routeKey, type WorkspaceRoute } from './workspaceModel';
import type { ViewDescription } from './types';
import { WorkspaceBarMenu } from './WorkspaceBarMenu';

const plan: WorkspaceRoute = { kind: 'page', id: 'p', title: 'Plan', workItemId: '12' };

/* A page with a work item and a kind, one in the Library with neither, and
   one whose project it names, with no work item. */
const finding: WorkspaceRoute = { kind: 'page', id: 'f', title: 'Login flake', workItemId: '12' };
const looseNote: WorkspaceRoute = { kind: 'page', id: 'n', title: 'Loose note' };
const projectPlan: WorkspaceRoute = { kind: 'page', id: 'p', title: 'Retry plan' };

/* A workspace whose pages draw a "⋯" button through WorkspaceBarMenu, and
   whose breadcrumb names a finding under Fix login, a loose page under the
   Library, and a plan under its project, Auth. */
function PagesWorkspace() {
  const tabs = useWorkspaceTabs('account');
  const describePage = (route: WorkspaceRoute): ViewDescription | undefined => route.id === 'f'
    ? { title: 'Login flake', icon: Lightbulb, workItem: { id: '12', title: 'Fix login' } }
    : route.id === 'n' ? { title: 'Loose note', row: 'library' }
      : route.id === 'p' ? { title: 'Retry plan', project: { id: 'auth', name: 'Auth' } } : describeRoute(route);
  return <>
    <button onClick={() => tabs.open({ kind: 'workItem', id: '12', title: 'Fix login' })}>Open item</button>
    <button onClick={() => tabs.open(finding)}>Open finding</button>
    <button onClick={() => tabs.open(looseNote)}>Open note</button>
    <button onClick={() => tabs.open(projectPlan)}>Open plan page</button>
    <FactoryWorkspace tabs={tabs} describeRoute={describePage} renderRoute={route => route.kind === 'page'
      ? <WorkspaceBarMenu><button type="button">{`More on ${route.title}`}</button></WorkspaceBarMenu>
      : <p>{route.projectId ? `${route.kind} of ${route.projectId}` : route.kind}</p>} />
  </>;
}

/* Build belongs to the work item Fix login, as the side bar and the breadcrumb read it. */
const describeRoute = (route: WorkspaceRoute): ViewDescription | undefined => route.kind === 'agent'
  ? { title: 'Build', tone: 'accent', workItem: { id: '12', title: 'Fix login' } }
  : route.kind === 'workItem' && route.id === '12' ? { title: 'Fix login', workItem: { id: '12', title: 'Fix login' } } : undefined;

function Workspace({ start = true, keysActive = true, onToggleSidebar = () => {}, onOpenSearch, itemContent = null, shown, entry }: {
  start?: boolean; keysActive?: boolean; onToggleSidebar?: () => void; onOpenSearch?: () => void; itemContent?: ReactNode;
  shown?: boolean; entry?: InboxEntry;
}) {
  const tabs = useWorkspaceTabs('account');
  return <>
    <button onClick={() => tabs.open({ kind: 'workItem', id: '12', title: 'Fix login' })}>Open item</button>
    <button onClick={() => tabs.open(plan)}>Open plan</button>
    <button onClick={() => tabs.open({ kind: 'workItem', id: '13', title: 'Fix sync' })}>Open second item</button>
    <button onClick={() => tabs.open({ kind: 'inbox' })}>Open inbox</button>
    <button onClick={() => tabs.open({ kind: 'agents' })}>Open agents</button>
    <FactoryWorkspace tabs={tabs} getTabEntry={id => id === entry?.item.id ? entry : undefined} keysActive={keysActive} shown={shown} describeRoute={describeRoute}
      onStartWork={start ? () => tabs.open({ kind: 'start' }) : undefined}
      onToggleSidebar={onToggleSidebar} onOpenSearch={onOpenSearch} terminal={<textarea aria-label="Shell" />}
      modeSwitch={<span>Mode switch</span>}
      renderRoute={(route, ctx) => {
        if (route.kind === 'start') return <p>Composer</p>;
        return route.kind === 'workItem'
          ? <>{itemContent}
            <button onClick={() => ctx.open({ kind: 'agent', id: 'a', title: 'Build', workItemId: '12' })}>Open Build</button>
            <button onClick={() => ctx.workItemTab('activity')}>Subview: {route.tab ?? 'overview'}</button></>
          : <input aria-label={route.title || route.kind} />;
      }} />
  </>;
}
const press = (target: Element, key: string) => fireEvent.keyDown(target, { key, metaKey: true });
const breadcrumbs = () => screen.getAllByRole('navigation', { name: 'Where you are' });
const view = (name: string) => screen.getByRole('region', { name });

/* What a view in a panel sees of that panel. */
function Look({ name }: { name: string }) {
  const { visible, returns } = usePanelLook();
  return <button>{`${name} ${visible ? 'showing' : 'hidden'}, ${returns} returns`}</button>;
}

describe('FactoryWorkspace', () => {
  it('draws the tab strip in the title bar row, and only while Factory is on screen', async () => {
    const shell = (active: boolean) => <AppHeaderProvider>
      <AppTitlebar />
      <main><AppHeaderScope active={active}><Workspace /></AppHeaderScope></main>
    </AppHeaderProvider>;
    const { rerender } = render(shell(true));
    await userEvent.click(screen.getByRole('button', { name: 'Open item' }));
    const row = within(screen.getByTestId('app-titlebar'));
    expect(row.getByRole('tab', { name: 'Fix login' })).toHaveAttribute('aria-selected', 'true');
    expect(within(screen.getByRole('main')).queryByRole('tablist')).toBeNull();
    rerender(shell(false));
    expect(screen.queryByRole('tablist')).toBeNull();
    rerender(shell(true));
    expect(row.getByRole('tab', { name: 'Fix login' })).toHaveAttribute('aria-selected', 'true');
  });

  it.each([
    ['in the first tab', looseNote, ['Loose note', 'Dropped work']],
    ["in its work item's tab", { ...looseNote, workItemId: '40' }, ['New work item', 'Dropped work']],
  ])("names a page's work item in its tab when only the page knows the item and opens %s", async (_place, note, names) => {
    function Page() {
      const tabs = useWorkspaceTabs('account');
      return <>
        <button onClick={() => tabs.open(note)}>Open note</button>
        <FactoryWorkspace tabs={tabs} renderRoute={route => <p>{route.kind}</p>}
          describeRoute={route => route.kind === 'page' ? { title: 'Loose note', workItem: { id: '40', title: 'Dropped work' } } : undefined} />
      </>;
    }
    render(<Page />);
    await userEvent.click(screen.getByRole('button', { name: 'Open note' }));
    const shown = () => screen.getAllByRole('tab').map(tab => tab.getAttribute('aria-label'));
    if (note.workItemId) expect(shown()).toEqual(names);
    await userEvent.click(within(screen.getAllByRole('navigation', { name: 'Where you are' })[0]).getByRole('button', { name: 'Dropped work' }));
    expect(shown()).toEqual(names);
    expect(screen.getByRole('tab', { name: 'Dropped work' })).toHaveAttribute('aria-selected', 'true');
  });

  it('heads the workspace with the tab strip where no title bar is mounted', () => {
    const { container } = render(<Workspace />);
    expect(container.querySelector('.factory-workspace')!.firstElementChild).toContainElement(screen.getByRole('tablist'));
  });

  it('opens on New work item, with disabled history, its box, and the switch outside its panel', () => {
    render(<Workspace start={false} />);
    expect(breadcrumbs()).toHaveLength(1);
    expect(breadcrumbs()[0]).toHaveTextContent('New work item');
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'New work item' })).toHaveAttribute('aria-selected', 'true');
    const panel = view('New work item');
    expect(within(panel).getByText('Composer')).toBeVisible();
    expect(within(panel).queryByText('Mode switch')).toBeNull();
    expect(screen.getByRole('button', { name: 'Back' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Forward' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: 'Split view' })).toBeNull();
    expect(screen.queryByRole('button', { name: /New work item/ })).toBeNull();
  });

  it('keeps focus on Forward as a step reaches the end of the history, and a press there changes nothing', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByText('Open item'));
    fireEvent.click(screen.getByText('Open Build'));
    const back = screen.getByRole('button', { name: 'Back' });
    const forward = screen.getByRole('button', { name: 'Forward' });
    fireEvent.click(back);
    act(() => forward.focus());
    fireEvent.click(forward);
    expect(breadcrumbs()[0]).toHaveTextContent(/^Fix login›Build$/);
    expect(forward).toHaveAttribute('aria-disabled', 'true');
    expect(forward).toHaveFocus();
    fireEvent.click(forward);
    fireEvent.contextMenu(forward);
    expect(breadcrumbs()[0]).toHaveTextContent(/^Fix login›Build$/);
    fireEvent.click(back);
    fireEvent.contextMenu(back);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('names the view in the breadcrumb after its work item, whose link opens the work item\'s page as a new step', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByText('Open item'));
    expect(breadcrumbs()[0]).toHaveTextContent(/^Fix login$/);
    fireEvent.click(screen.getByText('Open Build'));
    const crumb = breadcrumbs()[0];
    expect(crumb).toHaveTextContent('Fix login›Build');
    expect(within(crumb).getByText('Build')).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(crumb).getByRole('button', { name: 'Fix login' }));
    expect(breadcrumbs()[0]).toHaveTextContent(/^Fix login$/);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(breadcrumbs()[0]).toHaveTextContent('Fix login›Build');
  });

  it('draws a line icon before each breadcrumb level, a work item\'s page icon and then the page\'s own, with no state dot', () => {
    render(<PagesWorkspace />);
    fireEvent.click(screen.getByText('Open finding'));
    const crumb = breadcrumbs()[0];
    expect(crumb).toHaveTextContent(/^Fix login›Login flake$/);
    const icons = crumb.querySelectorAll('svg.factory-workspace__crumb-icon');
    expect(icons).toHaveLength(2);
    expect(icons[0]).toHaveClass('lucide-factory-work-item');
    expect(icons[0].nextElementSibling).toBe(within(crumb).getByRole('button', { name: 'Fix login' }));
    expect(icons[1]).toHaveClass('lucide-lightbulb');
    expect(icons[1].nextElementSibling).toBe(within(crumb).getByText('Login flake'));
    for (const icon of icons) expect(icon).toHaveAttribute('aria-hidden', 'true');
    /* The crumb holds its two levels and nothing else: no state dot after the title. */
    expect(Array.from(crumb.children).map(child => child.getAttribute('class')?.split(' ').find(name => name.startsWith('factory-'))))
      .toEqual(['factory-workspace__crumb-icon', 'factory-workspace__crumb-link', 'factory-workspace__crumb-sep',
        'factory-workspace__crumb-icon', 'factory-workspace__crumb-here']);
    fireEvent.click(screen.getByText('Open note'));
    const library = breadcrumbs()[0];
    expect(library).toHaveTextContent(/^Library›Loose note$/);
    const [book, ...rest] = library.querySelectorAll('svg.factory-workspace__crumb-icon');
    expect(book).toHaveClass('lucide-book');
    expect(rest).toHaveLength(0);
  });

  it('names a page with no work item after its project, with a folder icon, and the project\'s link opens its Library', () => {
    render(<PagesWorkspace />);
    fireEvent.click(screen.getByText('Open plan page'));
    const crumb = breadcrumbs()[0];
    expect(crumb).toHaveTextContent(/^Auth›Retry plan$/);
    expect(crumb).not.toHaveTextContent('Library');
    const [folder, ...rest] = crumb.querySelectorAll('svg.factory-workspace__crumb-icon');
    expect(folder).toHaveClass('lucide-folder');
    expect(folder.nextElementSibling).toBe(within(crumb).getByRole('button', { name: 'Auth' }));
    expect(rest).toHaveLength(0);
    fireEvent.click(within(crumb).getByRole('button', { name: 'Auth' }));
    expect(screen.getByText('library of auth')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(breadcrumbs()[0]).toHaveTextContent(/^Auth›Retry plan$/);
  });

  it('draws the shown view\'s menu right after the breadcrumb, and moves it with the view the pane shows', () => {
    render(<PagesWorkspace />);
    fireEvent.click(screen.getByText('Open finding'));
    const bar = breadcrumbs()[0].parentElement!;
    const slot = breadcrumbs()[0].nextElementSibling as HTMLElement;
    expect(slot).toHaveClass('factory-workspace__view-menu');
    expect(within(slot).getByRole('button', { name: 'More on Login flake' })).toBeInTheDocument();
    expect(within(view('Login flake')).queryByRole('button', { name: /^More on/ })).toBeNull();
    fireEvent.click(screen.getByText('Open note'));
    expect(within(slot).getByRole('button', { name: 'More on Loose note' })).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'More on Login flake' })).toBeNull();
    fireEvent.click(screen.getByText('Open item'));
    expect(within(bar).queryByRole('button', { name: /^More on/ })).toBeNull();
    expect(slot).toBeEmptyDOMElement();
    fireEvent.click(screen.getByRole('tab', { name: 'Loose note' }));
    expect(within(slot).getByRole('button', { name: 'More on Loose note' })).toBeInTheDocument();
  });

  it('draws a view\'s menu in place outside the workspace', () => {
    render(<WorkspaceBarMenu><button type="button">More</button></WorkspaceBarMenu>);
    expect(screen.getByRole('button', { name: 'More' })).toBeInTheDocument();
  });

  it('opens help or an ask from the active bar and leaves fields and outside controls alone', () => {
    const onOpenAsk = vi.fn();
    const state = snapshot({ open_asks: [ask('oldest', { kind: 'question', source: 'mcp', expiry_effect: 'no_answer', session_id: 'coordinator' })] });
    render(<><Workspace /><FactoryKeysHost onOpenAsk={onOpenAsk}
      inbox={{ view: { kind: 'list', tab: 'open' }, latest: [], load: { snapshot: state } }} /></>);
    for (const key of ['?', 'a']) {
      expect(fireEvent.keyDown(screen.getByText('Open item'), { key })).toBe(true);
      expect(fireEvent.keyDown(screen.getByRole('textbox', { name: 'Shell' }), { key })).toBe(true);
    }
    const bar = breadcrumbs()[0];
    expect(fireEvent.keyDown(bar, { key: 'a' })).toBe(false);
    expect(onOpenAsk).toHaveBeenCalledExactlyOnceWith(state.open_asks[0]);
    expect(fireEvent.keyDown(bar, { key: '?' })).toBe(false);
    expect(screen.getByRole('dialog')).toBeVisible();
  });

  it("keeps a work item's selected subview in its own tab through a close and Undo", () => {
    render(<Workspace />);
    fireEvent.click(screen.getByText('Open item'));
    fireEvent.click(within(view('Fix login')).getByRole('button', { name: 'Subview: overview' }));
    expect(within(view('Fix login')).getByRole('button', { name: 'Subview: activity' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open second item' }));
    expect(within(view('Fix sync')).getByRole('button', { name: 'Subview: overview' })).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'Fix login' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close Fix login' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(within(view('Fix login')).getByRole('button', { name: 'Subview: activity' })).toBeVisible();
  });

  it('cycles in either direction from a terminal and reopens the closed tab with its own history', () => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(true);
    try {
      render(<ToastProvider><Workspace /><div className="xterm"><textarea aria-label="Agent shell" /></div></ToastProvider>);
      fireEvent.click(screen.getByText('Open item'));
      fireEvent.click(screen.getByText('Open plan'));
      fireEvent.click(screen.getByText('Open second item'));
      const shell = screen.getByRole('textbox', { name: 'Agent shell' });
      act(() => shell.focus());
      fireEvent.keyDown(shell, { key: 'Tab', ctrlKey: true, shiftKey: true });
      expect(view('Plan')).toBeVisible();
      fireEvent.keyDown(shell, { key: 'Tab', ctrlKey: true });
      expect(view('Fix sync')).toBeVisible();
      fireEvent.click(screen.getByRole('tab', { name: 'Fix login' }));
      press(document.body, 'w');
      expect(screen.queryByRole('tab', { name: 'Fix login' })).toBeNull();
      fireEvent.keyDown(document.body, { key: 'T', metaKey: true, shiftKey: true });
      expect(view('Plan')).toBeVisible();
      press(document.body, '[');
      expect(view('Fix login')).toBeVisible();
      fireEvent.click(screen.getAllByRole('tab')[0]);
      press(document.body, 'w');
      expect(screen.getAllByRole('tab')).toHaveLength(3);
    } finally { platform.mockRestore(); }
  });

  it.each([[0, 'Closed.'], [1, 'Build keeps running.'], [2, '2 agents keep running.']] as const)(
    'closes a background tab with %i running agents and restores its history with Undo', async (count, message) => {
      const sessions = Array.from({ length: count }, (_, i) => agent(String(i), '12'));
      const [entry] = buildEntries(snapshot({ sessions, work_items: [workItem(1, {
        id: '12', title: 'Fix login', session_ids: sessions.map(row => row.session_id),
      })] }));
      render(<ToastProvider><Workspace entry={entry} /></ToastProvider>);
      fireEvent.click(screen.getByText('Open item'));
      fireEvent.click(screen.getByText('Open plan'));
      fireEvent.click(screen.getByText('Open second item'));
      // Hover normally reveals this button. jsdom doesn't calculate CSS hover.
      const button = document.querySelector<HTMLButtonElement>('button[aria-label="Close Fix login"]')!;
      fireEvent.click(button);
      expect(view('Fix sync')).toBeVisible();
      expect(screen.getByText(message)).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
      expect(view('Plan')).toBeVisible();
      press(document.body, '[');
      expect(view('Fix login')).toBeVisible();
    });

  it('sizes the Terminal at the height it shares with the panel in Cowork and Code, by keys and by drag', () => {
    act(() => terminalHeight.set(400));
    try {
      render(<Workspace />);
      const divider = screen.getByRole('separator', { name: 'Resize Terminal' });
      const slot = screen.getByRole('textbox', { name: 'Shell' }).parentElement!;
      expect(slot).toHaveStyle({ height: '400px' });
      expect(divider).toHaveAttribute('aria-valuemin', '160');
      expect(divider).toHaveAttribute('aria-valuemax', '520');
      fireEvent.keyDown(divider, { key: 'ArrowUp' });
      expect(terminalHeight.get()).toBe(416);
      expect(slot).toHaveStyle({ height: '416px' });
      const workspace = divider.parentElement!;
      vi.spyOn(workspace, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 800));
      Object.assign(divider, { hasPointerCapture: () => true, setPointerCapture: () => {} });
      fireEvent.pointerDown(divider, { button: 0, pointerId: 1 });
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 450 });
      expect(terminalHeight.get()).toBe(350);
      expect(slot).toHaveStyle({ height: '350px' });
    } finally {
      act(() => terminalHeight.set(TERMINAL_HEIGHT.initial));
      window.localStorage.removeItem('cowork.userTerminal.height');
    }
  });

  it('retains an unsent question and its reading position through an agent visit and clears the answer after submission', async () => {
    const send = vi.fn();
    const question = ask('question', { kind: 'question', work_item_id: '12', opened_seq: 5, storeEpoch: 1, expiry_effect: 'no_answer',
      summary: 'Which build?', questions: [{ text: 'Which build?', options: [], multi_select: false, is_other: true }] });
    function WorkItem() {
      const [answered, setAnswered] = useState(false);
      return <div data-testid="item-scroll">
        <FactoryAskCards asks={answered ? [] : [question]} onOpenTerminal={() => {}}
          onAnswer={async (...args) => { send(...args); setAnswered(true); }} />
      </div>;
    }
    render(<Workspace itemContent={<WorkItem />} />);
    fireEvent.click(screen.getByText('Open item'));
    const input = screen.getByRole('textbox', { name: 'Your answer' });
    const scroll = screen.getByTestId('item-scroll');
    scroll.scrollTop = 140;
    fireEvent.change(input, { target: { value: 'The green build' } });
    fireEvent.click(screen.getByText('Open Build'));
    expect(input).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue('The green build');
    expect(screen.getByTestId('item-scroll').scrollTop).toBe(140);
    await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(send).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('Open Build'));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByRole('textbox', { name: 'Your answer' })).toBeNull();
  });

  it('opens New work item on Cmd-N, and handles workspace chords before the shell', () => {
    const toggle = vi.fn();
    render(<Workspace onToggleSidebar={toggle} />);
    fireEvent.click(screen.getByText('Open agents'));
    press(document.body, 'n');
    expect(breadcrumbs()[0]).toHaveTextContent('New work item');
    const shell = screen.getByRole('textbox', { name: 'Shell' });
    const shellKey = vi.fn();
    shell.addEventListener('keydown', shellKey);
    for (const key of ['1', 'b']) expect(press(shell, key)).toBe(false);
    expect(toggle).toHaveBeenCalledOnce();
    expect(shellKey).not.toHaveBeenCalled();
    expect(breadcrumbs().map(crumb => crumb.textContent)).toEqual(['Inbox']);
    expect(press(shell, '+')).toBe(true);
    fireEvent.keyDown(shell, { key: 'a' });
    expect(shellKey).toHaveBeenCalledTimes(2);
    /* Cmd-\ opens no split view: the shell gets it. */
    expect(press(shell, '\\')).toBe(true);
    expect(shellKey).toHaveBeenCalledTimes(3);
    expect(breadcrumbs()).toHaveLength(1);
  });

  it('opens global search from Work items, Agents, and Library including a focused list field', () => {
    const search = vi.fn();
    render(<Workspace onOpenSearch={search} />);
    for (const [key, name] of [['1', 'inbox'], ['2', 'agents'], ['3', 'library']]) {
      press(document.body, key);
      const field = screen.getByRole('textbox', { name });
      act(() => field.focus());
      expect(press(field, 'k')).toBe(false);
    }
    expect(search).toHaveBeenCalledTimes(3);
  });

  it('puts the breadcrumb after Forward in the shared bar and opens search from either tab', () => {
    const search = vi.fn();
    render(<Workspace onOpenSearch={search} />);
    for (const opener of ['Open item', 'Open second item']) {
      fireEvent.click(screen.getByText(opener));
      const [crumb] = breadcrumbs();
      const bar = within(crumb.parentElement!);
      expect(bar.getByRole('group', { name: 'History' }).nextElementSibling).toBe(crumb);
      expect(bar.queryByRole('button', { name: /^Search/ })).toBeNull();
      press(crumb, 'k');
    }
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('leaves the modal in charge of workspace chords', () => {
    render(<><Workspace /><div role="dialog" aria-modal="true"><input aria-label="Modal input" /></div></>);
    expect(press(screen.getByRole('textbox', { name: 'Modal input' }), 'w')).toBe(true);
    expect(view('New work item')).toBeVisible();
  });

  it('keeps macOS Control+B in both terminal surfaces while Command+B toggles the sidebar', () => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(true);
    try {
      const toggle = vi.fn();
      render(<><Workspace onToggleSidebar={toggle} /><div className="xterm"><textarea aria-label="Agent shell" /></div></>);
      for (const name of ['Shell', 'Agent shell']) {
        const input = screen.getByRole('textbox', { name });
        const shellKey = vi.fn();
        input.addEventListener('keydown', shellKey);
        expect(fireEvent.keyDown(input, { key: 'b', ctrlKey: true })).toBe(true);
        expect(press(input, 'b')).toBe(false);
        expect(shellKey).toHaveBeenCalledOnce();
      }
      expect(toggle).toHaveBeenCalledTimes(2);
      platform.mockReturnValue(false);
      expect(fireEvent.keyDown(screen.getByRole('textbox', { name: 'Shell' }), { key: 'b', ctrlKey: true })).toBe(false);
      expect(toggle).toHaveBeenCalledTimes(3);
    } finally { platform.mockRestore(); }
  });

  it('off a Mac, leaves plain Ctrl chords to a terminal and takes them there with Shift', () => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(false);
    try {
      const toggle = vi.fn();
      const search = vi.fn();
      render(<ToastProvider><Workspace onToggleSidebar={toggle} onOpenSearch={search} />
        <div className="xterm"><textarea aria-label="Agent shell" /></div></ToastProvider>);
      fireEvent.click(screen.getByText('Open item'));
      fireEvent.click(screen.getByText('Open plan'));
      const shell = screen.getByRole('textbox', { name: 'Agent shell' });
      const shellKey = vi.fn();
      shell.addEventListener('keydown', shellKey);
      /* A chord as a US keyboard types it, where Shift turns 1 into ! and [ into {. */
      const plain = (key: string, code: string) => fireEvent.keyDown(shell, { key, code, ctrlKey: true });
      const shifted = (key: string, code: string) => fireEvent.keyDown(shell, { key, code, ctrlKey: true, shiftKey: true });
      const chords = [['k', 'KeyK'], ['b', 'KeyB'], ['n', 'KeyN'], ['w', 'KeyW'], ['1', 'Digit1'], ['2', 'Digit2'], ['3', 'Digit3'],
        ['[', 'BracketLeft'], [']', 'BracketRight']] as const;
      for (const [key, code] of chords) expect(plain(key, code)).toBe(true);
      expect(shellKey).toHaveBeenCalledTimes(chords.length);
      expect(view('Plan')).toBeVisible();
      expect(toggle).not.toHaveBeenCalled();
      expect(search).not.toHaveBeenCalled();

      expect(shifted('{', 'BracketLeft')).toBe(false);
      expect(view('Fix login')).toBeVisible();
      expect(shifted('}', 'BracketRight')).toBe(false);
      expect(view('Plan')).toBeVisible();
      expect(shifted('W', 'KeyW')).toBe(false);
      expect(screen.queryByRole('tab', { name: 'Fix login' })).toBeNull();
      expect(shifted('T', 'KeyT')).toBe(false);
      expect(view('Plan')).toBeVisible();
      for (const [key, code, name] of [['!', 'Digit1', 'Inbox'], ['@', 'Digit2', 'Agents'], ['#', 'Digit3', 'Library'], ['N', 'KeyN', 'New work item']]) {
        expect(shifted(key, code)).toBe(false);
        expect(breadcrumbs()[0]).toHaveTextContent(name);
      }
      expect(shifted('B', 'KeyB')).toBe(false);
      expect(toggle).toHaveBeenCalledOnce();
      expect(shifted('K', 'KeyK')).toBe(false);
      expect(search).toHaveBeenCalledOnce();
      expect(shellKey).toHaveBeenCalledTimes(chords.length);

      /* On a Russian keyboard, W, K and B type their own letters. */
      fireEvent.click(screen.getByText('Open item'));
      expect(plain('ц', 'KeyW')).toBe(true);
      expect(shifted('Ц', 'KeyW')).toBe(false);
      expect(screen.queryByRole('tab', { name: 'Fix login' })).toBeNull();
      expect(shifted('Е', 'KeyT')).toBe(false);
      expect(screen.getByRole('tab', { name: 'Fix login' })).toBeVisible();
      expect(shifted('Л', 'KeyK')).toBe(false);
      expect(search).toHaveBeenCalledTimes(2);
      /* On Dvorak, the key at W's place types a comma, and B is at N's. */
      expect(shifted('<', 'KeyW')).toBe(true);
      expect(shifted('B', 'KeyN')).toBe(false);
      expect(toggle).toHaveBeenCalledTimes(2);

      /* Copy, paste and find keep their meaning in a terminal. */
      for (const [key, code] of [['C', 'KeyC'], ['V', 'KeyV'], ['F', 'KeyF']]) expect(shifted(key, code)).toBe(true);
      /* Outside a terminal the chords take no Shift. */
      expect(fireEvent.keyDown(document.body, { key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true })).toBe(true);
      expect(fireEvent.keyDown(document.body, { key: 'b', code: 'KeyB', ctrlKey: true })).toBe(false);
      expect(toggle).toHaveBeenCalledTimes(3);
    } finally { platform.mockRestore(); }
  });

  it('on a Mac, takes no Ctrl+Shift or Cmd+Shift chord from a terminal but the reopen key', () => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(true);
    try {
      render(<><Workspace /><div className="xterm"><textarea aria-label="Agent shell" /></div></>);
      const shell = screen.getByRole('textbox', { name: 'Agent shell' });
      for (const [key, code] of [['K', 'KeyK'], ['W', 'KeyW'], ['N', 'KeyN'], ['!', 'Digit1'], ['{', 'BracketLeft']]) {
        expect(fireEvent.keyDown(shell, { key, code, ctrlKey: true, shiftKey: true })).toBe(true);
        expect(fireEvent.keyDown(shell, { key, code, metaKey: true, shiftKey: true })).toBe(true);
      }
    } finally { platform.mockRestore(); }
  });

  it.each([['Command on macOS', true], ['Control off macOS', false]] as const)(
    'leaves B and K with %s to an editable Markdown editor, and keeps them on the body and in a read-only one', (_, mac) => {
      const platform = vi.spyOn(host, 'isMac').mockReturnValue(mac);
      try {
        const toggle = vi.fn();
        const search = vi.fn();
        /* The content elements as CodeMirror draws them, editable and read-only. */
        const editors = <>
          <div className="cm-content" contentEditable suppressContentEditableWarning>
            <div className="cm-line"><span>Editable text</span></div>
          </div>
          <div className="cm-content" contentEditable={false} suppressContentEditableWarning>
            <div className="cm-line"><span>Read-only text</span></div>
          </div>
        </>;
        render(<Workspace onToggleSidebar={toggle} onOpenSearch={search} itemContent={editors} />);
        fireEvent.click(screen.getByText('Open item'));
        const chord = (target: Element, key: string) => fireEvent.keyDown(target, { key, metaKey: mac, ctrlKey: !mac });
        const editable = screen.getByText('Editable text');
        expect(chord(editable, 'b')).toBe(true);
        expect(chord(editable, 'k')).toBe(true);
        expect(toggle).not.toHaveBeenCalled();
        expect(search).not.toHaveBeenCalled();
        expect(chord(document.body, 'b')).toBe(false);
        expect(chord(document.body, 'k')).toBe(false);
        expect(toggle).toHaveBeenCalledOnce();
        expect(search).toHaveBeenCalledOnce();
        const readOnly = screen.getByText('Read-only text');
        expect(chord(readOnly, 'b')).toBe(false);
        expect(chord(readOnly, 'k')).toBe(false);
        expect(toggle).toHaveBeenCalledTimes(2);
        expect(search).toHaveBeenCalledTimes(2);
      } finally { platform.mockRestore(); }
    });

  it('leaves workspace shortcuts untouched while Factory is inactive', () => {
    render(<Workspace keysActive={false} />);
    expect(press(screen.getByRole('textbox', { name: 'Shell' }), '1')).toBe(true);
    expect(breadcrumbs()[0]).toHaveTextContent('New work item');
  });

  it('steps Back and Forward through a work item’s agents and pages in its own tab, and keeps each view as the user left it', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByText('Open item'));
    fireEvent.click(screen.getByText('Open Build'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Build' }), { target: { value: 'Typed' } });
    fireEvent.click(screen.getByText('Open plan'));
    /* A step moves no view's DOM, which would reload an iframe in it. */
    const panels = () => [...document.querySelectorAll('.factory-workspace__panel')];
    const mounted = panels();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('textbox', { name: 'Build' })).toHaveValue('Typed');
    expect(panels()).toHaveLength(mounted.length);
    panels().forEach((panel, at) => expect(panel).toBe(mounted[at]));
    press(document.body, '[');
    expect(screen.getByText('Open Build')).toBeVisible();
    press(document.body, ']');
    press(document.body, ']');
    expect(screen.getByRole('textbox', { name: 'Plan' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Forward' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('lists the steps behind in the "Back to" menu on a right-click or a held press, nearest first, and goes to the one picked', async () => {
    vi.useFakeTimers();
    try {
      render(<Workspace />);
      fireEvent.click(screen.getByText('Open item'));
      fireEvent.click(screen.getByText('Open Build'));
      fireEvent.click(screen.getByText('Open plan'));
      const back = screen.getByRole('button', { name: 'Back' });
      fireEvent.pointerDown(back, { button: 0 });
      act(() => { vi.advanceTimersByTime(499); });
      expect(screen.queryByRole('menu')).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      const menu = screen.getByRole('menu', { name: 'Back to' });
      expect(within(menu).getAllByRole('menuitem').map(item => item.textContent))
        .toEqual(['BuildFix login', 'Fix loginWork item']);
      expect(back).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(within(menu).getByRole('menuitem', { name: /^Fix login/ }));
      expect(screen.getByText('Open Build')).toBeVisible();
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.contextMenu(back);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(screen.getByText('Open Build')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Forward' })).not.toHaveAttribute('aria-disabled', 'true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks the Inbox\'s breadcrumb with its glyph and an "Inbox options" menu of New work item alone, with no Split view', async () => {
    vi.useFakeTimers();
    try {
      render(<Workspace />);
      fireEvent.click(screen.getByText('Open inbox'));
      const crumb = breadcrumbs()[0];
      expect(crumb).toHaveTextContent('Inbox');
      expect(crumb.querySelector('.factory-workspace__crumb-icon')).not.toBeNull();
      const more = within(crumb).getByRole('button', { name: 'Inbox options' });
      expect(more).toHaveAttribute('aria-haspopup', 'menu');
      expect(more).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(more);
      const menu = screen.getByRole('menu', { name: 'Inbox options' });
      expect(more).toHaveAttribute('aria-expanded', 'true');
      expect(within(menu).getAllByRole('menuitem').map(item => item.textContent?.replace(/⌘.*$|Ctrl.*$/, '')))
        .toEqual(['New work item']);
      /* Escape closes the menu and leaves the Inbox in view. */
      fireEvent.keyDown(menu, { key: 'Escape' });
      act(() => { vi.runOnlyPendingTimers(); });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(breadcrumbs()[0]).toHaveTextContent('Inbox');
      expect(screen.queryByRole('button', { name: 'Split view' })).toBeNull();
      fireEvent.click(more);
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /New work item/ }));
      act(() => { vi.runOnlyPendingTimers(); });
      expect(breadcrumbs()).toHaveLength(1);
      expect(breadcrumbs()[0]).toHaveTextContent('New work item');
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws no "Inbox options" when nothing starts work', () => {
    render(<Workspace start={false} />);
    fireEvent.click(screen.getByText('Open inbox'));
    expect(breadcrumbs()[0]).toHaveTextContent('Inbox');
    expect(screen.queryByRole('button', { name: 'Inbox options' })).toBeNull();
  });

  it('opens two work items in one workspace without a split control', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByText('Open item'));
    fireEvent.click(screen.getByText('Open second item'));
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(breadcrumbs()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /split view/i })).toBeNull();
    expect(screen.queryByRole('separator', { name: /pane/i })).toBeNull();
  });

  it('draws no Inbox glyph or "Inbox options" on New work item, a work item\'s page or the Agents list', () => {
    render(<Workspace />);
    const none = () => {
      expect(screen.queryByRole('button', { name: 'Inbox options' })).toBeNull();
      expect(document.querySelector('.factory-workspace__crumb-icon')).toBeNull();
    };
    none();
    fireEvent.click(screen.getByText('Open item'));
    none();
    fireEvent.click(screen.getByText('Open agents'));
    expect(breadcrumbs()[0]).toHaveTextContent('Agents');
    none();
  });

  it("moves focus to the page that a Send back's Open report opens, from the popover over the view it hides", async () => {
    const signOff = ask('build', { kind: 'sign_off', session_id: 'build-1', work_item_id: '12', opened_seq: 21, agent_name: 'Build', summary: 'The retry wraps the sync call.',
      handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true, then: { next_agent: 'review', goes_on: null, send_back_to: 'build', next_pick: null } } });
    function App() {
      const tabs = useWorkspaceTabs('account');
      return <>
        <button onClick={() => tabs.open({ kind: 'workItem', id: '12', title: 'Fix login' })}>Open item</button>
        <FactoryWorkspace tabs={tabs} keysActive describeRoute={describeRoute} renderRoute={(route, ctx) => route.kind === 'workItem'
          ? <InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { id: '12', findings_page_id: 'f' })] })}>
            <FactoryAskCards layout="rows" asks={[signOff]} onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()} onOpenPage={target => ctx.open({ ...target, kind: 'page' })} />
          </InboxSnapshotProvider> : <p>{route.kind === 'page' ? 'The findings page' : route.kind}</p>} />
      </>;
    }
    render(<App />);
    await userEvent.click(screen.getByText('Open item'));
    await userEvent.click(await screen.findByRole('button', { name: 'Send back to Build' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: /^Note for / })).getByRole('button', { name: 'Open report' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const page = screen.getByText('The findings page').closest<HTMLElement>('.factory-workspace__panel')!;
    expect(page).toBeVisible();
    await waitFor(() => expect(page).toHaveFocus());
  });

  it('moves focus to the view the pane shows when a step hides the view that held it', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByText('Open item'));
    fireEvent.click(screen.getByText('Open plan'));
    const field = screen.getByRole('textbox', { name: 'Plan' });
    act(() => field.focus());
    press(field, '[');
    expect(view('Fix login')).toHaveFocus();
  });

  it('counts a return each time the user comes back to a panel from the Terminal, and none for a move inside one', async () => {
    const user = userEvent.setup();
    render(<Workspace itemContent={<Look name="Item" />} />);
    await user.click(screen.getByText('Open item'));
    const look = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name} `) });
    const returns = () => Number(/(\d+) returns/.exec(look('Item').textContent ?? '')?.[1]);
    await user.click(look('Item'));
    const first = returns();
    await user.click(look('Item'));
    expect(returns()).toBe(first);
    await user.click(screen.getByRole('textbox', { name: 'Shell' }));
    expect(returns()).toBe(first);
    await user.click(look('Item'));
    expect(returns()).toBe(first + 1);
  });

  it('tells its panels they’re hidden while another workspace mode shows', async () => {
    const user = userEvent.setup();
    const view = render(<Workspace itemContent={<Look name="Item" />} />);
    await user.click(screen.getByText('Open item'));
    expect(screen.getByRole('button', { name: /^Item showing/ })).toBeVisible();
    view.rerender(<Workspace itemContent={<Look name="Item" />} shown={false} />);
    expect(screen.getByRole('button', { name: /^Item hidden/ })).toBeInTheDocument();
    view.rerender(<Workspace itemContent={<Look name="Item" />} shown />);
    expect(screen.getByRole('button', { name: /^Item showing/ })).toBeVisible();
  });

  it('saves the active view\'s page edit on Cmd-S, or Ctrl-S off macOS, while focus is on the body or the pane\'s bar, and leaves the key to a view', () => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(true);
    const key = routeKey({ kind: 'page', id: 'p' });
    const edit = {};
    const save = vi.fn();
    setViewEditSave(key, edit, save);
    try {
      render(<Workspace />);
      fireEvent.click(screen.getByText('Open item'));
      fireEvent.click(screen.getByText('Open plan'));
      const saveKey = (target: Element, mac: boolean) => fireEvent.keyDown(target, { key: 's', metaKey: mac, ctrlKey: !mac });
      expect(saveKey(document.body, true)).toBe(false);
      expect(save).toHaveBeenCalledOnce();
      expect(saveKey(breadcrumbs()[0], true)).toBe(false);
      expect(save).toHaveBeenCalledTimes(2);
      /* In a view, the view takes the key, as the page's editor does. */
      const field = screen.getByRole('textbox', { name: 'Plan' });
      const fieldKey = vi.fn();
      field.addEventListener('keydown', fieldKey);
      expect(saveKey(field, true)).toBe(true);
      expect(fieldKey).toHaveBeenCalledOnce();
      expect(saveKey(document.body, false)).toBe(true);
      platform.mockReturnValue(false);
      expect(saveKey(document.body, true)).toBe(true);
      expect(saveKey(document.body, false)).toBe(false);
      expect(save).toHaveBeenCalledTimes(3);
      /* A view that holds no page edit leaves the key alone. */
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(saveKey(document.body, false)).toBe(true);
      expect(save).toHaveBeenCalledTimes(3);
    } finally {
      setViewEditSave(key, edit, null);
      platform.mockRestore();
    }
  });

  it('shows one toast that names the page for each closing save that failed once its editor was gone', async () => {
    render(<StrictMode><ToastProvider><Workspace /></ToastProvider></StrictMode>);
    const toast = (title: string) => `Couldn’t save your changes to “${title}”. Cowork keeps the draft, and opening the page again restores it.`;
    act(() => reportClosingSaveFailure({ id: 'failed-1', pageId: 'p', title: 'Plan' }));
    expect(await screen.findByText(toast('Plan'))).toBeInTheDocument();
    act(() => reportClosingSaveFailure({ id: 'failed-2', pageId: 'q', title: 'Notes' }));
    expect(await screen.findByText(toast('Notes'))).toBeInTheDocument();
    expect(screen.getAllByText(toast('Plan'))).toHaveLength(1);
  });

  it('isolates account switches and ignores a previous account’s restore callback', () => {
    const { result, rerender } = renderHook(({ key }) => useWorkspaceTabs(key), { initialProps: { key: 'a' } });
    act(() => result.current.open({ kind: 'page', id: 'a-page' }));
    const old = result.current;
    rerender({ key: 'b' });
    rerender({ key: 'a' });
    act(() => old.replaceLayout(old.layout));
    expect(result.current.route.kind).toBe('start');
  });

  /* The window gives the keyboard back to what held it before the user went
     to another app, so a notification's click finds it in the Terminal. */
  it("moves the keyboard from an agent's Terminal to its view when a notification opens that view, and from nothing else", () => {
    const agentRoute: WorkspaceRoute = { kind: 'agent', id: 'a', title: 'Build', workItemId: '12' };
    let asks = 0;
    function Agent() {
      const tabs = useWorkspaceTabs('account');
      return <>
        <button onClick={() => tabs.open(agentRoute)}>Open agent</button>
        <button onClick={() => tabs.open({ ...agentRoute, notification: { kind: 'agent', sessionId: 'a', workItemId: '12', askId: `ask-${asks += 1}` } as WorkspaceRoute['notification'] })}>Notify</button>
        <FactoryWorkspace tabs={tabs} describeRoute={describeRoute} renderRoute={route => route.kind !== 'agent' ? null
          : <><input aria-label="Composer" /><div className="factory-agent__terminal"><textarea aria-label="Terminal input" /></div></>} />
      </>;
    }
    render(<Agent />);
    /* fireEvent's click moves no focus, as an OS notification's doesn't. */
    const notify = () => fireEvent.click(screen.getByText('Notify'));
    fireEvent.click(screen.getByText('Open agent'));
    const input = screen.getByRole('textbox', { name: 'Terminal input' });
    for (let click = 0; click < 2; click += 1) {
      act(() => input.focus());
      notify();
      expect(screen.getByRole('textbox', { name: 'Terminal input' })).toBe(input);
      expect(view('Build')).toHaveFocus();
    }
    const composer = screen.getByRole('textbox', { name: 'Composer' });
    act(() => composer.focus());
    notify();
    expect(composer).toHaveFocus();
  });
});
