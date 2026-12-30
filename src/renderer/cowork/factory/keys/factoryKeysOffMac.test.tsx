import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryAsk } from '../asks/types';
import type { FactoryInbox } from '../inbox/useFactoryInbox';

/* The Keys sheet off a Mac against the handlers of its keys: each row's own
   caps are pressed on the view that takes them. */

const bridge = vi.hoisted(() => ({ captureClose: vi.fn(async () => {}), onCloseTab: vi.fn<(close: () => void) => () => void>(() => () => {}) }));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryWorkspace: bridge,
}));
vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
vi.mock('../library/mermaid/bundle', () => ({ loadMermaidBundle: () => new Promise(() => {}) }));

import { host } from '../../../platform/host';
import { ToastProvider } from '../../components/ui/Toast';
import { terminalKeyAction } from '../../terminal/TerminalView';
import { terminalChord } from '../../terminal/UserTerminalPanel';
import { FactoryAskCard } from '../asks/FactoryAskCard';
import { ask, fourGroups, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { buildEntries } from '../inbox/inboxModel';
import { WorkItemsList } from '../inbox/WorkItemsList';
import { readRenderedSegments } from '../library/anchorResolver';
import { LibraryReader } from '../library/LibraryReader';
import { offsetsToRange } from '../library/traySelection';
import { FactoryWorkspace } from '../workspace/FactoryWorkspace';
import { useWorkspaceTabs } from '../workspace/useWorkspaceTabs';
import { factoryChordKey } from './factoryKeys';
import { FactoryKeysHost } from './FactoryKeysHost';
import { FactoryKeysSheet } from './FactoryKeysSheet';
import { WorkItemActionsProvider } from './workItemActions';

beforeEach(() => { vi.spyOn(host, 'isMac').mockReturnValue(false); });
afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

/* The place on a US keyboard of each key that types another character with
   Shift, or whose handler reads the place. */
const PLACES: Readonly<Record<string, string>> = { '[': 'BracketLeft', ']': 'BracketRight', '`': 'Backquote', '1': 'Digit1', '2': 'Digit2', '3': 'Digit3' };
const NAMES: Readonly<Record<string, string>> = { '↵': 'Enter', esc: 'Escape' };

/* What a Russian keyboard types at each letter's place. */
const RUSSIAN: ReadonlyMap<string, string> = new Map(Array.from('QWERTYUIOPASDFGHJKLZXCVBNM', (letter, at) => [letter, 'ЙЦУКЕНГШЩЗФЫВАПРОЛДЯЧСМИТЬ'[at]]));

/* The presses a row's caps stand for: each key that isn't Ctrl or Shift, held
   with those that are. A layout names what it types at a letter's place. */
function presses(caps: readonly string[], layout?: ReadonlyMap<string, string>): KeyboardEventInit[] {
  const held = { ctrlKey: caps.includes('Ctrl'), shiftKey: caps.includes('Shift') };
  return caps.filter(cap => cap !== 'Ctrl' && cap !== 'Shift').map(cap => {
    const letter = /^[A-Z]$/.test(cap);
    const typed = layout?.get(cap) ?? cap;
    return { key: NAMES[cap] ?? (letter && !held.shiftKey ? typed.toLowerCase() : typed), code: PLACES[cap] ?? (letter ? `Key${cap}` : ''), ...held };
  });
}

/* Each row of the sheet by its group and label, with its key caps. */
function sheetRows(): Map<string, string[]> {
  const sheet = render(<FactoryKeysSheet open onClose={() => {}} />);
  const rows = new Map(screen.getAllByRole('region').flatMap(group => Array.from(group.querySelectorAll('dt'), label =>
    [`${group.querySelector('h3')!.textContent}: ${label.textContent}`, Array.from(label.nextElementSibling!.children, cap => cap.textContent!)] as const)));
  sheet.unmount();
  return rows;
}

const work = snapshot({ work_items: [workItem(12)], open_asks: [ask('first', { work_item_id: workItemUuid(12) })] });
const actions = { close: vi.fn(), drop: vi.fn(), remind: vi.fn(), rename: vi.fn(), priority: vi.fn(), due: vi.fn(), openAsk: vi.fn(), search: vi.fn() };

function Workspace() {
  const tabs = useWorkspaceTabs('account');
  return <WorkItemActionsProvider value={actions}>
    <button onClick={() => { tabs.open({ kind: 'workItem', id: workItemUuid(12), title: 'Fix login' }); tabs.open({ kind: 'page', id: 'p', title: 'Plan', workItemId: workItemUuid(12) }); }}>Open item</button>
    <FactoryWorkspace tabs={tabs} keysActive onStartWork={() => {}} onOpenSearch={() => {}} onToggleSidebar={() => {}} terminal={null}
      renderRoute={route => <button>{`On ${route.kind}`}</button>} />
    <FactoryKeysHost pageVisible inbox={{ view: { kind: 'item', id: workItemUuid(12) }, latest: buildEntries(work), load: { snapshot: work } }} />
  </WorkItemActionsProvider>;
}
/* A work item's page in a tab of its own, two steps into its history. */
function onWorkspace(): Element {
  render(<ToastProvider><Workspace /></ToastProvider>);
  fireEvent.click(screen.getByText('Open item'));
  return screen.getByText('On page');
}

function onList(): Element {
  const data = fourGroups();
  const entries = buildEntries(data);
  const inbox = {
    chips: [], setChips: vi.fn(), entries, latest: entries, asks: data.open_asks, showItem: vi.fn(), showTab: vi.fn(), releaseList: vi.fn(),
    pendingMoves: { moves: new Map(), stopping: new Set() }, load: { snapshot: data, stale: false, failed: false, live: true, loading: false, syncedAt: null, retry: vi.fn() },
    listSnapshot: data, view: { kind: 'list', tab: 'open' }, holdHandlers: () => ({}), pendingUpdates: 0, applyUpdates: vi.fn(),
  } as unknown as FactoryInbox;
  render(<WorkItemActionsProvider value={actions}><WorkItemsList inbox={inbox} /></WorkItemActionsProvider>);
  return screen.getByRole('button', { name: 'B runs' }).closest('[data-work-item-id]')!;
}

function onReader(): Element {
  const { container } = render(<LibraryReader pageId="pg" text={'17 of 20 runs passed.\n'} version={3} loadPage={async () => null} tray={{
    pageId: 'pg', connected: true, notes: [], onHighlight: async () => true, onNote: async () => true, onToggle: () => {}, onSend: () => {}, onPlaced: () => {},
  }} />);
  const body = container.querySelector('.library-reader-column')!.lastElementChild!;
  const { segments } = readRenderedSegments(body as HTMLElement);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(offsetsToRange(segments, { start: 9, end: 20 })!);
  return container.querySelector('.library-reader')!;
}

function onAsk(): Element {
  const permission: FactoryAsk = ask('push', { harness: 'claude_code', session_id: 's1', summary: 'Run git status?',
    grant: { type: 'command', command: 'git status', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } });
  render(<FactoryAskCard ask={permission} onAnswer={async () => {}} onOpenTerminal={() => {}} />);
  return document.querySelector('article')!;
}

const taken = (view: () => Element) => (press: KeyboardEventInit) => !fireEvent.keyDown(view(), press);
const pressOf = (press: KeyboardEventInit) => ({ key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...press });

/* Where each group's keys go, and the rows some other handler takes. */
const GROUPS: Readonly<Record<string, (press: KeyboardEventInit) => boolean>> = {
  'Anywhere in Factory': taken(onWorkspace),
  'On a Library page': taken(onReader),
  'In a list': taken(onList),
  Tabs: taken(onWorkspace),
  'On a work item': taken(onWorkspace),
  'On an ask': taken(onAsk),
  'History and the Terminal': taken(onWorkspace),
};
const ROWS: Readonly<Record<string, (press: KeyboardEventInit) => boolean>> = {
  /* Esc clears a selection, so one is made first. */
  'In a list: Clear the selection': press => taken(() => {
    const row = onList();
    fireEvent.keyDown(row, { key: 'a', ctrlKey: true });
    return row;
  })(press),
  /* Desktop main takes Ctrl+W (workspace.test.ts) and asks for the close. */
  'Tabs: Close the tab': press => {
    onWorkspace();
    expect(press).toMatchObject({ code: 'KeyW', ctrlKey: true, shiftKey: false });
    return bridge.onCloseTab.mock.calls.length > 0;
  },
  /* The browser moves focus itself. */
  'On an ask: Move to the next button': press => !taken(onAsk)(press),
  'History and the Terminal: Show or hide the Terminal': press => terminalChord(pressOf(press)) === 'toggle',
  'History and the Terminal: New terminal tab': press => terminalChord(pressOf(press)) === 'new',
  'History and the Terminal: Copy from the terminal': press => terminalKeyAction(pressOf(press), true) === 'copy',
  'History and the Terminal: Leave the terminal': press => terminalKeyAction(pressOf(press), false) === 'leave',
};

/* The keys of the rows that nothing takes. */
function deadKeys(rows: ReadonlyMap<string, string[]>, layout?: ReadonlyMap<string, string>): string[] {
  const dead: string[] = [];
  for (const [row, caps] of rows) {
    const handled = ROWS[row] ?? GROUPS[row.slice(0, row.indexOf(':'))];
    expect(handled, row).toBeDefined();
    for (const press of presses(caps, layout)) {
      if (!handled(press)) dead.push(`${row} (${caps.join('+')}) ${press.key}`);
      cleanup();
    }
  }
  return dead;
}

describe('the Keys sheet off a Mac', () => {
  it('lists no key that does nothing', () => {
    const rows = sheetRows();
    expect(deadKeys(rows)).toEqual([]);
    expect(rows.size).toBe(41);
    for (const row of Object.keys(ROWS)) expect([...rows.keys()]).toContain(row);
  });

  it('lists no Ctrl key that does nothing on a Russian keyboard', () => {
    const rows = new Map([...sheetRows()].filter(([, caps]) => caps.includes('Ctrl')));
    expect(rows.size).toBe(20);
    expect(deadKeys(rows, RUSSIAN)).toEqual([]);
  });
});

it.each([
  ['W', 'BracketRight', 'w'], ['Z', 'BracketLeft', 'z'], ['}', 'BracketRight', ']'], ['Ъ', 'BracketRight', ']'], ['!', 'Digit1', '1'],
])('reads Ctrl+Shift with %s at %s as %s, so a Latin letter at a bracket keeps its own chord', (key, code, chord) => {
  expect(factoryChordKey(new KeyboardEvent('keydown', { key, code, ctrlKey: true, shiftKey: true }))).toBe(chord);
});
