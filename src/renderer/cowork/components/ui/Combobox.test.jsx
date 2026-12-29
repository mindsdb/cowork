import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Combobox } from './Combobox';
import { useNativeOverlayOpen } from '../../lib/nativeOverlay';

/* What the desktop browser stage reads: whether any overlay is open. */
function OverlayProbe() {
  return <output data-testid="overlay">{useNativeOverlayOpen() ? 'open' : 'clear'}</output>;
}

const FIVE = ['low', 'medium', 'high', 'xhigh', 'max'].map((v) => ({ value: v, label: v }));
const THREE = FIVE.slice(0, 3);

function Harness({ value, items, onValueChange = vi.fn(), ...rest }) {
  return (
    <Combobox
      value={value}
      onValueChange={onValueChange}
      groups={[{ key: 'g', name: null, items }]}
      ariaLabel="Effort"
      {...rest}
    />
  );
}

describe('Combobox', () => {
  it('fires onValueChange with the picked id, not the item object', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Harness value="low" items={FIVE} onValueChange={onValueChange} />);

    await user.click(screen.getByRole('combobox', { name: 'Effort' }));
    await user.click(screen.getByRole('option', { name: 'high' }));

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith('high');
  });

  // ENG-2416: Select needed a null guard for this case; Combobox does not.
  // Pinned so a Base UI bump that changes that fails here.
  it('does not fire onValueChange when options shrink under the value', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const { rerender } = render(<Harness value="max" items={FIVE} onValueChange={onValueChange} />);

    // Open and close once so the popup is mounted, as in the Select case.
    await user.click(screen.getByRole('combobox', { name: 'Effort' }));
    await user.keyboard('{Escape}');
    rerender(<Harness value="high" items={THREE} onValueChange={onValueChange} />);

    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox', { name: 'Effort' })).toHaveTextContent('high');
  });

  it('offers the typed text as the last row, whatever the filter matches, and picks it with the keyboard', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    function Typed() {
      const [query, setQuery] = useState('');
      return (
        <Harness
          value="low" items={FIVE} onValueChange={onValueChange} onQueryChange={setQuery}
          typedItem={query ? { value: query, label: `Use ${query}` } : null}
        />
      );
    }
    const options = () => screen.getAllByRole('option').map((option) => option.textContent);
    render(<Typed />);

    await user.click(screen.getByRole('combobox', { name: 'Effort' }));
    expect(options()).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    await user.keyboard('high');
    expect(options()).toEqual(['high', 'xhigh', 'Use high']);
    await user.keyboard('est');
    expect(options()).toEqual(['Use highest']);
    await user.keyboard('{Enter}');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('highest');

    // The next open starts with no typed text.
    await user.click(screen.getByRole('combobox', { name: 'Effort' }));
    expect(options()).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('selects a row with an empty value', async () => {
    const user = userEvent.setup();
    render(<Harness value="" items={[{ value: '', label: 'Default' }, ...THREE]} />);
    await user.click(screen.getByRole('combobox', { name: 'Effort' }));
    expect(screen.getByRole('option', { name: 'Default' })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps showing a value that is no longer in the list', () => {
    render(<Harness value="max" items={THREE} />);
    expect(screen.getByRole('combobox', { name: 'Effort' })).toHaveTextContent('max');
  });

  it('shows an info icon in place of the native title on a row with info', async () => {
    const user = userEvent.setup();
    const items = [{ value: 'auto', label: 'Auto', info: 'Picks the best model' }, { value: 'low', label: 'low' }];
    render(<Harness value="low" items={items} />);

    await user.click(screen.getByRole('combobox', { name: 'Effort' }));
    const auto = screen.getByRole('option', { name: /Auto/ });
    expect(auto).not.toHaveAttribute('title');
    expect(auto).toHaveAttribute('aria-description', 'Picks the best model');
    expect(screen.getAllByTestId('combobox-item-info')).toHaveLength(1);
    expect(screen.getByRole('option', { name: 'low' })).toHaveAttribute('title', 'low');
  });
});

describe('Combobox over the desktop browser pane', () => {
  it('counts its popup as an overlay while it is open, through a close the caller cancels', async () => {
    const user = userEvent.setup();
    let keepOpen = true;
    const onOpenChange = (next, details) => {
      if (!next && keepOpen) details.cancel();
    };
    render(<><Harness value="low" items={FIVE} onOpenChange={onOpenChange} /><OverlayProbe /></>);
    expect(screen.getByTestId('overlay')).toHaveTextContent('clear');

    await user.click(screen.getByRole('combobox', { name: 'Effort' }));
    expect(screen.getByTestId('overlay')).toHaveTextContent('open');

    // The caller cancels the close, so the popup stays and so does the count.
    await user.keyboard('{Escape}');
    expect(screen.getByRole('option', { name: 'high' })).toBeInTheDocument();
    expect(screen.getByTestId('overlay')).toHaveTextContent('open');

    keepOpen = false;
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('overlay')).toHaveTextContent('clear');
  });
});
