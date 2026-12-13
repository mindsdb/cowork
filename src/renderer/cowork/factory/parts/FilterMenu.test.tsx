import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GitPullRequest, Tag } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { FilterBar } from './FilterBar';
import { anyFilterSet, FilterMenu, useFilterMenu, type FilterProperty, type FilterSet } from './FilterMenu';

const KIND: FilterProperty = {
  id: 'kind', label: 'Kind', icon: Tag, kind: 'values', selected: ['small_fix'],
  options: [
    { value: 'feature', label: 'Feature', icon: <svg data-testid="feature-icon" />, count: 1 },
    { value: 'small_fix', label: 'Small fix', count: 2 },
    { value: 'debug', label: 'Debug', count: 0 },
  ],
};
const HAS_PR: FilterProperty = { id: 'pr', label: 'Has PR', icon: GitPullRequest, kind: 'flag', set: false };

function Filters(props: Partial<FilterSet>) {
  const menu = useFilterMenu();
  const filters: FilterSet = {
    properties: [KIND, HAS_PR],
    onToggleValue: () => {}, onSetFlag: () => {}, onRemove: () => {}, onClear: () => {},
    ...props,
  };
  return <>
    <FilterMenu menu={menu} {...filters} />
    {anyFilterSet(filters.properties) && <FilterBar menu={menu} {...filters} />}
  </>;
}

async function openKind() {
  await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
  const menu = await screen.findByRole('dialog', { name: 'Filter' });
  await userEvent.click(within(menu).getByRole('button', { name: 'Kind' }));
  return menu;
}

describe('FilterMenu', () => {
  it('names the funnel Filter and fills it while a filter is set', () => {
    const { rerender } = render(<Filters />);
    expect(screen.getByRole('button', { name: 'Filter' })).toHaveAttribute('data-active', 'true');
    rerender(<Filters properties={[{ ...KIND, selected: [] }, HAS_PR]} />);
    expect(screen.getByRole('button', { name: 'Filter' })).not.toHaveAttribute('data-active');
  });

  it('lists the properties, and shows a value property\'s values with their icons and counts', async () => {
    render(<Filters />);
    const button = screen.getByRole('button', { name: 'Filter' });
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const menu = await screen.findByRole('dialog', { name: 'Filter' });
    expect(within(menu).getByRole('button', { name: 'Has PR' })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole('button', { name: 'Kind' }));
    expect(within(menu).getByRole('textbox', { name: 'Kind…' })).toHaveAttribute('placeholder', 'Kind…');
    const values = within(menu).getByRole('group', { name: 'Kind' });
    expect(within(values).getAllByRole('checkbox').map(row => row.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    const smallFix = within(values).getByRole('checkbox', { name: 'Small fix' });
    expect(within(smallFix).getByText('2')).toHaveClass('factory-filter-menu__count');
    expect(smallFix).toHaveAccessibleDescription('2');
    const feature = within(values).getByRole('checkbox', { name: 'Feature' });
    expect(within(feature).getByTestId('feature-icon').parentElement).toHaveClass('factory-filter-menu__option-icon');
  });

  it('narrows the values by label as you type, in any case', async () => {
    render(<Filters />);
    const menu = await openKind();
    const search = within(menu).getByRole('textbox', { name: 'Kind…' });
    await userEvent.type(search, 'FI');
    expect(within(menu).getAllByRole('checkbox').map(row => row.textContent)).toEqual(['Small fix2']);
    await userEvent.clear(search);
    await userEvent.type(search, 'zzz');
    expect(within(menu).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(menu).getByText('No matches')).toBeInTheDocument();
  });

  it('calls back at once on a check and keeps the menu open', async () => {
    const onToggleValue = vi.fn();
    render(<Filters onToggleValue={onToggleValue} />);
    const menu = await openKind();
    await userEvent.click(within(menu).getByRole('checkbox', { name: 'Debug' }));
    expect(onToggleValue).toHaveBeenCalledExactlyOnceWith('kind', 'debug');
    await userEvent.click(within(menu).getByRole('checkbox', { name: 'Small fix' }));
    expect(onToggleValue).toHaveBeenLastCalledWith('kind', 'small_fix');
    expect(screen.getByRole('dialog', { name: 'Filter' })).toBeInTheDocument();
  });

  it('sets a flag on a pick and closes', async () => {
    const onSetFlag = vi.fn();
    render(<Filters onSetFlag={onSetFlag} />);
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    const menu = await screen.findByRole('dialog', { name: 'Filter' });
    await userEvent.click(within(menu).getByRole('button', { name: 'Has PR' }));
    expect(onSetFlag).toHaveBeenCalledExactlyOnceWith('pr');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closes on Escape', async () => {
    render(<Filters />);
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    await screen.findByRole('dialog', { name: 'Filter' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Filter' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('moves along the field and the rows with the arrow keys, and checks with Space', async () => {
    const onToggleValue = vi.fn();
    render(<Filters onToggleValue={onToggleValue} />);
    await userEvent.click(screen.getByRole('button', { name: 'Kind is Small fix' }));
    const menu = await screen.findByRole('dialog', { name: 'Filter' });
    const search = within(menu).getByRole('textbox', { name: 'Kind…' });
    await waitFor(() => expect(search).toHaveFocus());
    await userEvent.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('checkbox', { name: 'Feature' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('checkbox', { name: 'Small fix' })).toHaveFocus();
    await userEvent.keyboard(' ');
    expect(onToggleValue).toHaveBeenCalledExactlyOnceWith('kind', 'small_fix');
    await userEvent.keyboard('{End}');
    expect(within(menu).getByRole('checkbox', { name: 'Debug' })).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    expect(search).toHaveFocus();
  });
});
