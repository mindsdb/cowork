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

  it('shows Delete disabled, saying why, to someone who may not manage the artifact', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    render(<MoreActionsMenu items={[reload]} canManage={false} onDelete={onDelete} />);
    const menu = await openMenu(user);
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Reload preview', 'DeleteOwner only']);
    const del = within(menu).getByRole('menuitem', { name: 'Delete' });
    expect(del).toHaveAttribute('aria-disabled', 'true');
    expect(del).toHaveTextContent('Owner only');
    expect(del).toHaveAttribute('title', 'Only the artifact owner can delete it.');
    await user.click(del);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('gives no reason when Delete is only busy', async () => {
    const user = userEvent.setup();
    render(<MoreActionsMenu canManage deleteDisabled onDelete={vi.fn()} />);
    const del = within(await openMenu(user)).getByRole('menuitem', { name: 'Delete' });
    expect(del).toHaveAttribute('aria-disabled', 'true');
    expect(del).toHaveTextContent(/^Delete$/);
    expect(del).not.toHaveAttribute('title');
  });
});
