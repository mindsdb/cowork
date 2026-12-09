import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MoreActionsMenu, moreActionsItems } from './MoreActionsMenu';

const reload = { key: 'reload', label: 'Reload preview', onClick: () => {} };

describe('moreActionsItems', () => {
  it('puts Delete last, past a divider, for someone who may manage the artifact', () => {
    const onDelete = vi.fn();
    const items = moreActionsItems({ items: [reload], canManage: true, onDelete, deleteLabel: 'Delete', deleteDisabled: true });
    expect(items.map((item) => item.key || (item.divider && 'divider'))).toEqual(['reload', 'divider', 'delete']);
    expect(items[2]).toMatchObject({ label: 'Delete', danger: true, disabled: true, onClick: onDelete });
  });

  it('leaves Delete out for a viewer', () => {
    expect(moreActionsItems({ items: [reload], canManage: false, onDelete: vi.fn(), deleteLabel: 'Delete' })).toEqual([reload]);
  });

  it('draws no divider above a lone Delete', () => {
    const items = moreActionsItems({ canManage: true, onDelete: vi.fn(), deleteLabel: 'Delete' });
    expect(items.map((item) => item.key)).toEqual(['delete']);
  });
});

describe('MoreActionsMenu', () => {
  it('draws no button with nothing to offer', () => {
    render(<MoreActionsMenu canManage={false} onDelete={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  it('opens on its trigger and runs Delete', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    render(<MoreActionsMenu canManage onDelete={onDelete} triggerClassName="doc-iconbtn" />);
    const trigger = screen.getByRole('button', { name: 'More actions' });
    expect(trigger).toHaveClass('doc-iconbtn');
    await user.click(trigger);
    const menu = await screen.findByRole('menu');
    await user.click(within(menu).getByRole('menuitem', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
