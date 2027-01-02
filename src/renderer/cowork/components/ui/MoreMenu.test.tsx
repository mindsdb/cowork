// @vitest-environment happy-dom

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MoreMenu, type MoreMenuItem } from './MoreMenu';

const open = () => userEvent.click(screen.getByRole('button', { name: 'More actions' }));

describe('MoreMenu', () => {
  it('draws a bordered ⋯ at the row’s size, and nothing with no items', () => {
    const { container, rerender } = render(<MoreMenu size="xs" items={[{ label: 'Rename' }]} />);
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveClass('btn', 'default', 'icon', 'xs');
    rerender(<MoreMenu items={[null, false, undefined]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('drops the border when quiet, at the row’s size, and still opens its menu', async () => {
    render(<MoreMenu quiet items={[{ label: 'Rename' }]} />);
    const button = screen.getByRole('button', { name: 'More actions' });
    expect(button).toHaveClass('btn', 'subtle', 'icon', 'sm');
    expect(button).not.toHaveClass('default');
    await open();
    expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeVisible();
  });

  it('joins a list inside its items, and skips an empty one', async () => {
    const { container, rerender } = render(<MoreMenu items={[[null], undefined]} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<MoreMenu items={[[{ label: 'Stop here' }, null], { label: 'Details' }]} />);
    await open();
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent)).toEqual(['Stop here', 'Details']);
  });

  it('keeps an action’s shortcut on its item, and runs it', async () => {
    const onClick = vi.fn();
    render(<MoreMenu items={[{ label: 'Stop here', shortcut: 'Meta+Enter', offReason: 'No report written', onClick }]} />);
    await open();
    const item = await screen.findByRole('menuitem', { name: /^Stop here/ });
    expect(item).toHaveAttribute('aria-keyshortcuts', 'Meta+Enter');
    expect(item).toHaveTextContent('Stop hereCtrl+↵');
    await userEvent.click(item);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it.each([{ disabled: true }, { busy: true }])('says why an action is off, and runs nothing: %o', async off => {
    const onClick = vi.fn();
    render(<MoreMenu items={[{ label: 'Stop here', shortcut: 'Meta+Enter', offReason: 'No report written', onClick, ...off }]} />);
    await open();
    const item = await screen.findByRole('menuitem', { name: /^Stop here/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('Stop hereNo report written');
    await userEvent.click(item);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('takes no item that can be off without a reason, or undefined in its place', () => {
    /* @ts-expect-error An item that can be off names why. */
    const silent: MoreMenuItem = { label: 'Clear', disabled: true };
    const said: MoreMenuItem = { label: 'Clear', disabled: true, offReason: undefined };
    render(<MoreMenu items={[silent, said]} />);
    expect(screen.getByRole('button', { name: 'More actions' })).toBeVisible();
  });

  it('draws an ActionSpec’s danger tone in red', async () => {
    render(<MoreMenu label="More for Coding standards" items={[{ label: 'Clear', tone: 'danger' }]} />);
    await userEvent.click(screen.getByRole('button', { name: 'More for Coding standards' }));
    expect(await screen.findByRole('menuitem', { name: 'Clear' })).toHaveClass('text-danger');
  });
});
