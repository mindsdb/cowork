import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { useFactoryAsks } from '../asks/useFactoryAsks';
import { WorkItemFrameCounter } from '../asks/workItemChanges';
import { FactoryInboxMain, InboxSidebarSection, useFactoryInbox } from './FactoryInbox';
import { fourGroups, snapshot, workItem } from './inboxFixtures';
import type { InboxSnapshot } from './inboxModel';

vi.mock('../asks/useFactoryAsks', () => ({ useFactoryAsks: vi.fn(), useFollowPart: vi.fn() }));

function supply(state: InboxSnapshot) {
  vi.mocked(useFactoryAsks).mockReturnValue({
    asks: state.open_asks, answer: vi.fn(), undoRuleSave: vi.fn(), loading: false, error: false,
    snapshot: state, syncedAt: 0, fileRead: 0, libraryWrites: { workItems: new Map(), pages: new Map() }, streamOpens: 0, retry: vi.fn(), followUsage: vi.fn(() => () => {}), live: true,
    epoch: state.epoch, workItemChanges: new WorkItemFrameCounter(), followPart: vi.fn(() => () => {}), subscribeStoreMoved: vi.fn(() => () => {}),
  });
}

function Window() {
  const inbox = useFactoryInbox({ enabled: true, storeKey: 'account', onOpen: () => {} });
  return <>
    <nav><InboxSidebarSection inbox={inbox} active envLines={[]} /></nav>
    <main><FactoryInboxMain inbox={inbox} /></main>
  </>;
}

beforeEach(() => supply(fourGroups()));

it('replaces held rows and forgets a missing selection when the store is restored', async () => {
  const view = render(<Window />);
  const nav = within(screen.getByRole('navigation'));
  await userEvent.click(nav.getByRole('button', { name: /B runs/ }));
  expect(within(screen.getByRole('main')).getByRole('heading', { name: 'B runs' })).toBeVisible();
  const restored = snapshot({ epoch: 2, work_items: [workItem(9, { title: 'Restored item' })] });
  supply(restored);
  view.rerender(<Window />);
  expect(nav.getByRole('button', { name: /Restored item/ })).toBeVisible();
  expect(nav.queryByRole('button', { name: /B runs/ })).toBeNull();
  expect(within(screen.getByRole('main')).getByRole('tab', { name: /^Open/ })).toBeVisible();
  supply({ ...restored, work_items: [...restored.work_items, workItem(2)] });
  view.rerender(<Window />);
  expect(within(screen.getByRole('main')).getByRole('tab', { name: /^Open/ })).toBeVisible();
});

/* A restored store's lean read leaves the dropped items out, so it can't say
   the selected item is gone: the page stays on it until a read with the
   dropped items lacks it too. */
it('keeps a selection the restored lean read lacks until a read with the dropped items lacks it too', async () => {
  const view = render(<Window />);
  const nav = within(screen.getByRole('navigation'));
  const main = () => within(screen.getByRole('main'));
  await userEvent.click(nav.getByRole('button', { name: /B runs/ }));
  const restored = snapshot({ epoch: 2, work_items: [workItem(9, { title: 'Restored item' })] });
  supply({ ...restored, left_out: ['dropped'] });
  view.rerender(<Window />);
  expect(main().queryByRole('tab', { name: /^Open/ })).toBeNull();
  supply(restored);
  view.rerender(<Window />);
  expect(main().getByRole('tab', { name: /^Open/ })).toBeVisible();
});
