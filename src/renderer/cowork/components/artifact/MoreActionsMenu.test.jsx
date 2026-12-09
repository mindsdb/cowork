import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MoreActionsMenu } from './MoreActionsMenu';

const reload = { key: 'reload', label: 'Reload preview', onClick: () => {} };

async function openMenu(user) {
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  return screen.findByRole('menu');
}

describe('MoreActionsMenu', () => {
  it('puts Delete last, past a divider, for someone who may manage the artifact', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    render(<MoreActionsMenu items={[reload]} canManage onDelete={onDelete} />);
    const menu = await openMenu(user);
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Reload preview', 'Delete']);
    expect(within(menu).getByRole('separator')).toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitem', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('draws no divider above a lone Delete, and the caller\'s trigger style', async () => {
    const user = userEvent.setup();
    render(<MoreActionsMenu canManage onDelete={vi.fn()} triggerClassName="doc-iconbtn" />);
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveClass('doc-iconbtn');
    const menu = await openMenu(user);
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Delete']);
    expect(within(menu).queryByRole('separator')).toBeNull();
  });

  it('draws no button with nothing to offer', () => {
    render(<MoreActionsMenu canManage={false} onDelete={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });
});
