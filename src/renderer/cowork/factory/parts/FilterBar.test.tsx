import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Folder, GitPullRequest, ListOrdered, Tag } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { FilterBar } from './FilterBar';
import { FilterMenu, useFilterMenu, type FilterProperty, type FilterSet } from './FilterMenu';

const KIND: FilterProperty = {
  id: 'kind', label: 'Kind', icon: Tag, kind: 'values', selected: ['small_fix', 'feature'],
  options: [
    { value: 'feature', label: 'Feature', count: 1 },
    { value: 'small_fix', label: 'Small fix', count: 2 },
    { value: 'debug', label: 'Debug', count: 1 },
  ],
};
const PROJECT: FilterProperty = {
  id: 'project', label: 'Project', icon: Folder, kind: 'values', selected: ['auth'],
  options: [{ value: 'auth', label: 'auth', icon: <svg data-testid="auth-icon" />, count: 3 }],
};
const STEP: FilterProperty = {
  id: 'step', label: 'Step', icon: ListOrdered, kind: 'values', selected: [],
  options: [{ value: 'build', label: 'Build', count: 4 }],
};
const HAS_PR: FilterProperty = { id: 'pr', label: 'Has PR', icon: GitPullRequest, kind: 'flag', set: true };

function Filters(props: Partial<FilterSet>) {
  const menu = useFilterMenu();
  const filters: FilterSet = {
    properties: [KIND, PROJECT, STEP, HAS_PR],
    onToggleValue: () => {}, onSetFlag: () => {}, onRemove: () => {}, onClear: () => {},
    ...props,
  };
  return <><FilterMenu menu={menu} {...filters} /><FilterBar menu={menu} {...filters} /></>;
}

const chip = (property: string) => screen.getByText(property).closest('.factory-filter-chip') as HTMLElement;

describe('FilterBar', () => {
  it('names the bar Filters and its buttons', () => {
    render(<Filters />);
    const bar = screen.getByRole('group', { name: 'Filters' });
    expect(within(bar).getByRole('button', { name: 'Add filter' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Clear' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Remove filter: Kind' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Remove filter: Has PR' })).toBeInTheDocument();
  });

  it('draws a chip for each set filter only', () => {
    render(<Filters />);
    expect(screen.getAllByText(/^(Kind|Project|Has PR)$/)).toHaveLength(3);
    expect(screen.queryByText('Step')).toBeNull();
  });

  it('says "is" for one value and "is any of" for several', () => {
    render(<Filters />);
    expect(within(chip('Project')).getByText('is')).toHaveClass('factory-filter-chip__operator');
    expect(within(chip('Kind')).getByText('is any of')).toHaveClass('factory-filter-chip__operator');
  });

  it('joins the values with commas in the order they were checked, each with its icon, and names the button with the whole chip', () => {
    render(<Filters />);
    const kind = within(chip('Kind')).getByRole('button', { name: 'Kind is any of Small fix, Feature' });
    expect(kind).toHaveClass('factory-filter-chip__values');
    expect(kind).toHaveTextContent(/^Small fix, Feature$/);
    const auth = within(chip('Project')).getByRole('button', { name: 'Project is auth' });
    expect(within(auth).getByTestId('auth-icon').parentElement).toHaveClass('factory-filter-chip__value-icon');
  });

  it('draws a flag chip as its name and the × alone, with no operator', () => {
    render(<Filters />);
    const flag = chip('Has PR');
    expect(within(flag).queryByText(/^is/)).toBeNull();
    expect(flag.querySelectorAll('.factory-filter-chip__segment')).toHaveLength(1);
    expect(within(flag).getAllByRole('button')).toHaveLength(1);
  });

  it('removes one filter with its ×', async () => {
    const onRemove = vi.fn();
    render(<Filters onRemove={onRemove} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove filter: Kind' }));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith('kind');
  });

  it('clears every filter with Clear', async () => {
    const onClear = vi.fn();
    render(<Filters onClear={onClear} />);
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it("opens the menu at a chip's values from its values", async () => {
    render(<Filters />);
    const values = screen.getByRole('button', { name: 'Kind is any of Small fix, Feature' });
    expect(values).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(values);
    const menu = await screen.findByRole('dialog', { name: 'Filter' });
    expect(within(menu).getByRole('checkbox', { name: 'Small fix' })).toHaveAttribute('aria-checked', 'true');
    expect(within(menu).getByRole('checkbox', { name: 'Debug' })).toHaveAttribute('aria-checked', 'false');
    expect(values).toHaveAttribute('aria-expanded', 'true');
  });

  it('moves focus to + when a chip\'s × leaves other chips, and to the funnel on Clear', async () => {
    render(<Filters />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove filter: Kind' }));
    expect(screen.getByRole('button', { name: 'Add filter' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByRole('button', { name: 'Filter' })).toHaveFocus();
  });

  it("moves focus to the funnel when the last chip's × removes the bar's last chip", async () => {
    render(<Filters properties={[STEP, HAS_PR]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove filter: Has PR' }));
    expect(screen.getByRole('button', { name: 'Filter' })).toHaveFocus();
  });

  it('opens the menu at its property list from +', async () => {
    render(<Filters />);
    await userEvent.click(screen.getByRole('button', { name: 'Add filter' }));
    const menu = await screen.findByRole('dialog', { name: 'Filter' });
    expect(within(menu).getAllByRole('button').map(row => row.textContent)).toEqual(['Kind', 'Project', 'Step', 'Has PR']);
  });

  it("keeps its chips and turns off +, each chip's values and ×, and Clear while the filters can't change", async () => {
    const onRemove = vi.fn();
    const onClear = vi.fn();
    function Locked() {
      const menu = useFilterMenu();
      const filters: FilterSet = { properties: [KIND, HAS_PR], onToggleValue: () => {}, onSetFlag: () => {}, onRemove, onClear };
      return <><FilterMenu menu={menu} disabled {...filters} /><FilterBar menu={menu} disabled {...filters} /></>;
    }
    render(<Locked />);
    const bar = screen.getByRole('group', { name: 'Filters' });
    expect(chip('Kind')).toBeInTheDocument();
    for (const name of ['Add filter', 'Kind is any of Small fix, Feature', 'Remove filter: Kind', 'Remove filter: Has PR', 'Clear']) {
      expect(within(bar).getByRole('button', { name })).toBeDisabled();
    }
    await userEvent.click(within(bar).getByRole('button', { name: 'Clear' }));
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove filter: Kind' }));
    await userEvent.click(within(bar).getByRole('button', { name: 'Add filter' }));
    expect(onClear).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
