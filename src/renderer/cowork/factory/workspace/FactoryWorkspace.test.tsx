import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { host } from '../../../platform/host';
import { ToastProvider } from '../../components/ui/Toast';

import { FactoryAskCards } from '../asks/FactoryAskCards';
import { ask, snapshot } from '../inbox/inboxFixtures';
import { FactoryKeysHost } from '../keys/FactoryKeysHost';
import { reportClosingSaveFailure } from '../library/closingSaveFailures';
import { setTabEditSave } from '../library/pageEditSaves';
import { TERMINAL_HEIGHT, terminalHeight } from '../../terminal/panelState';
import { FactoryWorkspace } from './FactoryWorkspace';
import { usePanelLook } from './panelVisible';
import { useWorkspaceTabs } from './useWorkspaceTabs';
import { routeKey } from './workspaceModel';

function Workspace({ start = true, keysActive = true, onToggleSidebar = () => {}, onOpenSearch, itemContent = null, shown, coordinator = <span>Coordinator panel</span> }: {
  start?: boolean; keysActive?: boolean; onToggleSidebar?: () => void; onOpenSearch?: () => void; itemContent?: ReactNode;
  shown?: boolean; coordinator?: ReactNode;
}) {
  const tabs = useWorkspaceTabs('account');
  return <>
    <button onClick={() => tabs.open({ kind: 'workItem', id: '12', title: 'Fix login' })}>Open item</button>
    <button onClick={() => tabs.open({ kind: 'page', id: 'p', title: 'Plan' })}>Open plan</button>
    <FactoryWorkspace tabs={tabs} keysActive={keysActive} startBox={<p>Composer</p>} shown={shown}
      onStartWork={start ? () => tabs.open({ kind: 'start' }) : undefined}
      onToggleSidebar={onToggleSidebar} onOpenSearch={onOpenSearch} terminal={<textarea aria-label="Shell" />}
      modeSwitch={<span>Mode switch</span>} coordinator={coordinator}
      renderRoute={(route, ctx) => route.kind === 'workItem'
        ? <>{itemContent}<button onClick={() => ctx.open({ kind: 'agent', id: 'a', title: 'Build' }, { inPlace: true })}>Open Build</button></>
        : <input aria-label={route.title || route.kind} />} />
  </>;
}
const press = (target: Element, key: string) => fireEvent.keyDown(target, { key, metaKey: true });

/* What a view in a panel sees of that panel. */
function Look({ name }: { name: string }) {
  const { visible, returns } = usePanelLook();
  return <button>{`${name} ${visible ? 'showing' : 'hidden'}, ${returns} returns`}</button>;
}

describe('FactoryWorkspace', () => {
  it('opens on Welcome, with disabled history, the embedded composer, and the switch and coordinator outside its panel', () => {
    render(<Workspace start={false} />);
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'Welcome' })).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('tabpanel');
    const title = within(panel).getByRole('heading', { name: 'Start your first work item' });
    expect(title).toBeVisible();
    expect(title.parentElement).toHaveClass('factory-start-column');
    expect(title.parentElement).toContainElement(within(panel).getByText('Composer'));
    expect(within(panel).getByText('Composer')).toBeVisible();
    expect(within(panel).queryByText('Mode switch')).toBeNull();
    expect(within(panel).queryByText('Coordinator panel')).toBeNull();
    expect(screen.getByText('Coordinator panel')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Forward' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Start work/ })).toBeNull();
  });


  it('draws the Agents tab with a list icon', () => {
    render(<Workspace />);
    press(document.body, '2');
    const tab = screen.getByRole('tab', { name: 'Agents' });
    expect(tab.querySelector('svg.lucide-list')).toBeInTheDocument();
    expect(tab.querySelector('svg.lucide-square-terminal')).toBeNull();
  });

  it('opens help or an ask from the active strip and leaves fields and outside controls alone', () => {
    const onOpenAsk = vi.fn();
    const state = snapshot({ open_asks: [ask('oldest', { kind: 'question', source: 'mcp', expiry_effect: 'no_answer', session_id: 'coordinator' })] });
    render(<><Workspace /><FactoryKeysHost onOpenAsk={onOpenAsk}
      inbox={{ view: { kind: 'list', tab: 'open' }, latest: [], load: { snapshot: state } }} /></>);
    for (const key of ['?', 'a']) {
      expect(fireEvent.keyDown(screen.getByText('Open item'), { key })).toBe(true);
      expect(fireEvent.keyDown(screen.getByRole('textbox', { name: 'Shell' }), { key })).toBe(true);
    }
    const tab = screen.getByRole('tab', { name: 'Welcome' });
    expect(fireEvent.keyDown(tab, { key: 'a' })).toBe(false);
    expect(onOpenAsk).toHaveBeenCalledExactlyOnceWith(null);
    expect(fireEvent.keyDown(tab, { key: '?' })).toBe(false);
    expect(screen.getByRole('dialog')).toBeVisible();
  });

  it('gives the empty pane keyboard focus, routes a list there, and closes the tab whose close button has focus', async () => {
    const user = userEvent.setup();
    render(<Workspace />);
    press(document.body, '\\');
    const empty = screen.getByRole('group', { name: 'Drop to open it in this pane' });
    expect(empty).toHaveAttribute('tabindex', '0');
    act(() => screen.getByRole('separator', { name: 'Resize panes' }).focus());
    await user.tab();
    expect(empty).toHaveFocus();
    press(empty, '2');
    const rightTab = screen.getByRole('tab', { name: 'Agents' });
    const leftTab = screen.getByRole('tab', { name: 'Welcome' });
    const lists = screen.getAllByRole('tablist');
    expect(lists[1]).toContainElement(rightTab);
    act(() => rightTab.focus());
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    const leftClose = screen.getByRole('button', { name: 'Close tab · Welcome' });
    expect(leftClose).toHaveFocus();
    press(leftClose, 'w');
    expect(leftTab).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Agents' })).toHaveFocus();
  });

  it('collapses an empty split without closing an open tab', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByText('Open plan'));
    press(document.body, '\\');
    const empty = screen.getByRole('group', { name: 'Drop to open it in this pane' });
    act(() => empty.focus());
    fireEvent.click(screen.getByRole('button', { name: 'Collapse panel' }));
    expect(screen.getAllByRole('tablist')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Welcome' })).toBeVisible();
  });

  it.each(['pointerUp', 'lostPointerCapture', 'pagehide'] as const)('previews the split until %s, then commits its last width', end => {
    render(<Workspace />);
    press(document.body, '\\');
    const divider = screen.getByRole('separator', { name: 'Resize panes' });
    const grid = divider.parentElement!;
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 500));
    Object.assign(divider, { hasPointerCapture: () => true, setPointerCapture: () => {} });
    fireEvent.pointerDown(divider, { button: 0, pointerId: 1 });
    for (const x of [600, 700]) fireEvent.pointerMove(divider, { pointerId: 1, clientX: x });
    expect(grid.style.getPropertyValue('--factory-pane-fraction')).toBe('50%');
    expect(grid.style.getPropertyValue('--factory-drag-fraction')).toBe('70%');
    if (end === 'pagehide') act(() => { window.dispatchEvent(new Event('pagehide')); });
    else fireEvent[end](divider, { pointerId: 1 });
    expect(grid.style.getPropertyValue('--factory-drag-fraction')).toBe('');
    expect(grid.style.getPropertyValue('--factory-pane-fraction')).toBe('70%');
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(grid.style.getPropertyValue('--factory-pane-fraction')).toBe('75%');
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

  it('opens Start work from its button, keeps it on the left after a split, and handles workspace chords before the shell', () => {
    const toggle = vi.fn();
    render(<Workspace onToggleSidebar={toggle} />);
    fireEvent.click(screen.getByRole('button', { name: /Start work/ }));
    expect(screen.getByRole('tab', { name: 'Start work' })).toHaveAttribute('aria-selected', 'true');
    const shell = screen.getByRole('textbox', { name: 'Shell' });
    const shellKey = vi.fn();
    shell.addEventListener('keydown', shellKey);
    for (const key of ['1', 'b', '\\']) expect(press(shell, key)).toBe(false);
    expect(toggle).toHaveBeenCalledOnce();
    expect(shellKey).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: 'Work items' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tablist')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /Start work \(/ })).toHaveLength(1);
    expect(press(shell, '+')).toBe(true);
    fireEvent.keyDown(shell, { key: 'a' });
    expect(shellKey).toHaveBeenCalledTimes(2);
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

  it('leaves the modal in charge of workspace chords', () => {
    render(<><Workspace /><div role="dialog" aria-modal="true"><input aria-label="Modal input" /></div></>);
    expect(press(screen.getByRole('textbox', { name: 'Modal input' }), 'w')).toBe(true);
    expect(screen.getByRole('tab', { name: 'Welcome' })).toBeVisible();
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
    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });

  it('opens a child in place and keeps Back and Forward within the tab', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByText('Open item'));
    fireEvent.click(screen.getByText('Open Build'));
    expect(screen.queryByRole('tab', { name: 'Build' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Build' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Open Build')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
    expect(screen.getByRole('textbox', { name: 'Build' })).toBeVisible();
  });

  it('moves a tab into a new pane without remounting the page and restores the prior tab on close', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByText('Open item'));
    fireEvent.click(screen.getByText('Open plan'));
    const plan = screen.getByRole('textbox', { name: 'Plan' });
    fireEvent.change(plan, { target: { value: 'Draft' } });
    const transferred = new Map<string, string>();
    const dataTransfer = { effectAllowed: '', setData: (k: string, v: string) => transferred.set(k, v), getData: (k: string) => transferred.get(k) };
    fireEvent.dragStart(screen.getByRole('tab', { name: 'Plan' }), { dataTransfer });
    const right = document.querySelector('[data-half="1"]')!;
    fireEvent.dragOver(right, { dataTransfer });
    fireEvent.drop(right, { dataTransfer });
    expect(screen.getAllByRole('tabpanel')).toHaveLength(2);
    expect(screen.getByRole('textbox', { name: 'Plan' })).toBe(plan);
    expect(plan).toHaveValue('Draft');
    press(plan, 'w');
    expect(screen.getByRole('tab', { name: 'Fix login' })).toHaveAttribute('aria-selected', 'true');
  });

  it('counts a return each time the user comes back to a panel from the Terminal or the other panel, and none for a move inside one', async () => {
    const user = userEvent.setup();
    render(<Workspace itemContent={<Look name="Item" />} coordinator={<Look name="Coordinator" />} />);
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
    await user.click(look('Coordinator'));
    expect(look('Coordinator')).toHaveTextContent(`Coordinator showing, ${first + 2} returns`);
    await user.click(look('Coordinator'));
    await user.click(screen.getByRole('textbox', { name: 'Shell' }));
    expect(returns()).toBe(first + 2);
    await user.click(look('Coordinator'));
    expect(returns()).toBe(first + 3);
  });

  it('tells its panels they’re hidden while another workspace mode shows, and the coordinator too', async () => {
    const user = userEvent.setup();
    const view = render(<Workspace itemContent={<Look name="Item" />} coordinator={<Look name="Coordinator" />} />);
    await user.click(screen.getByText('Open item'));
    expect(screen.getByRole('button', { name: /^Item showing/ })).toBeVisible();
    view.rerender(<Workspace itemContent={<Look name="Item" />} coordinator={<Look name="Coordinator" />} shown={false} />);
    expect(screen.getByRole('button', { name: /^Item hidden/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Coordinator hidden/ })).toBeInTheDocument();
    view.rerender(<Workspace itemContent={<Look name="Item" />} coordinator={<Look name="Coordinator" />} shown />);
    expect(screen.getByRole('button', { name: /^Item showing/ })).toBeVisible();
  });

  it('saves the active tab\'s page edit on Cmd-S, or Ctrl-S off macOS, while focus is on the body or the tab strip, and leaves the key to a view', () => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(true);
    const key = routeKey({ kind: 'page', id: 'p' });
    const edit = {};
    const save = vi.fn();
    setTabEditSave(key, edit, save);
    try {
      render(<Workspace />);
      fireEvent.click(screen.getByText('Open item'));
      fireEvent.click(screen.getByText('Open plan'));
      const saveKey = (target: Element, mac: boolean) => fireEvent.keyDown(target, { key: 's', metaKey: mac, ctrlKey: !mac });
      expect(saveKey(document.body, true)).toBe(false);
      expect(save).toHaveBeenCalledOnce();
      expect(saveKey(screen.getByRole('tab', { name: 'Plan' }), true)).toBe(false);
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
      /* A tab that holds no page edit leaves the key alone. */
      fireEvent.click(screen.getByRole('tab', { name: 'Fix login' }));
      expect(saveKey(document.body, false)).toBe(true);
      expect(save).toHaveBeenCalledTimes(3);
    } finally {
      setTabEditSave(key, edit, null);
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
    expect(result.current.route?.kind).toBe('welcome');
  });
});
