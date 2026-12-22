import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Select } from './Select';
import { useNativeOverlayOpen } from '../../lib/nativeOverlay';

/* What the desktop browser stage reads: whether any overlay is open. */
function OverlayProbe() {
  return <output data-testid="overlay">{useNativeOverlayOpen() ? 'open' : 'clear'}</output>;
}

const OPTIONS = [
  { value: 'name', label: 'Name' },
  { value: 'date', label: 'Date' },
  { separator: true },
  { value: 'locked', label: 'Locked', disabled: true },
];

function Harness({ initial = 'name', options = OPTIONS, ...rest }) {
  const onValueChange = rest.onValueChange || vi.fn();
  return <Select value={initial} onValueChange={onValueChange} options={options} {...rest} />;
}

describe('Select', () => {
  it('opens the popup and lists its options on trigger click', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('combobox'));

    expect(screen.getByRole('option', { name: 'Date' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Locked' })).toBeInTheDocument();
  });

  it('fires onValueChange with the picked value, not an event', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);

    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: 'Date' }));

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith('date');
  });

  it('does not fire onValueChange when a disabled option is clicked', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);

    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: 'Locked' }));

    expect(onValueChange).not.toHaveBeenCalled();
  });

  // Regression (ENG-2416): Base UI ≥ 1.7 fires onValueChange(null) when the
  // selected value drops out of a shrinking option list, even if the caller
  // moved `value` onto the new list in the same render. A listbox user can never
  // pick null, so the wrapper drops it instead of letting it overwrite the
  // caller's choice.
  it('does not forward the null Base UI emits when options shrink under the value', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const five = ['low', 'medium', 'high', 'xhigh', 'max'].map((v) => ({ value: v, label: v }));
    const three = five.slice(0, 3);
    const { rerender } = render(<Harness initial="max" options={five} onValueChange={onValueChange} />);

    await user.click(screen.getByRole('combobox'));
    await user.keyboard('{Escape}');
    // Precondition: the closed popup stays mounted. That is what lets Base UI
    // re-register the shrunk list and emit the null. If this ever fails, the
    // rest of the test no longer exercises the guard.
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    rerender(<Harness initial="high" options={three} onValueChange={onValueChange} />);

    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox')).toHaveTextContent('high');
  });

  it('shows the placeholder when no value is selected', () => {
    render(<Harness initial={null} placeholder="Pick one…" />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Pick one…');
  });

  // Regression: an unselected control must read as a prompt, not a value. Base
  // UI stamps `data-placeholder` on the value span when nothing is selected;
  // we mute it via `data-[placeholder]:text-ink-4`. happy-dom can't compute the
  // resolved color, so guard the attribute + class that carry the cue — and
  // assert a selected value is NOT flagged as a placeholder.
  it('marks the value span as a placeholder (muted) only when nothing is selected', () => {
    const { rerender } = render(<Harness initial={null} placeholder="Pick one…" />);
    const valueSpan = document.querySelector('span[data-placeholder]');
    expect(valueSpan).not.toBeNull();
    expect(valueSpan.textContent).toBe('Pick one…');
    expect(valueSpan.className).toContain('data-[placeholder]:text-ink-4');

    rerender(<Harness initial="date" placeholder="Pick one…" />);
    expect(document.querySelector('span[data-placeholder]')).toBeNull();
  });

  it('renders the current option label in the trigger', () => {
    render(<Harness initial="date" />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Date');
  });

  // Regression (ENG-1246): Base UI's <Select.Value> treats an empty-string
  // value as "nothing selected" and renders the placeholder, even when an
  // option with value '' exists. Call sites that need a real "All projects" /
  // "No project" catch-all must therefore give it a NON-empty sentinel value —
  // an option valued '' shows the placeholder on the closed control while its
  // item still carries a checkmark, which is exactly the display bug. This test
  // pins that behavior so the sentinel workaround isn't "simplified" away.
  it('shows the placeholder for an empty-string value even when a value="" option exists', () => {
    render(
      <Harness
        initial=""
        placeholder="Pick one…"
        options={[{ value: '', label: 'All projects' }, ...OPTIONS]}
      />,
    );
    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveTextContent('Pick one…');
    expect(trigger).not.toHaveTextContent('All projects');
  });

  // Complement to the above: a non-empty sentinel value DOES resolve to its
  // label, which is why the call sites switched from '' to '__all_projects__'.
  it('renders the label for a non-empty sentinel value', () => {
    render(
      <Harness
        initial="__all_projects__"
        options={[{ value: '__all_projects__', label: 'All projects' }, ...OPTIONS]}
      />,
    );
    expect(screen.getByRole('combobox')).toHaveTextContent('All projects');
  });

  it('sets aria-invalid on the trigger when invalid', () => {
    render(<Harness invalid />);
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-invalid', 'true');
  });

  // Regression: preflight is disabled, so an explicit `border-solid` is the
  // only thing overriding the trigger <button>'s UA-default `border-style:
  // outset` (which rendered as a beveled/uneven 1px border in Chromium).
  // happy-dom doesn't apply the UA default, so we can't assert the computed
  // style here — guard the class that carries the fix instead.
  it('keeps border-solid on the trigger so the border is not UA-default outset', () => {
    render(<Harness />);
    expect(screen.getByRole('combobox').className).toContain('border-solid');
  });

  // Regression: the popup must keep a visible border. It's a <div>, and
  // preflight is disabled, so a bare `border` leaves border-style at the UA
  // default `none` (border-width collapses to 0 → no border). Without it the
  // borderless popup all but disappears on a light surface (only a soft
  // shadow separates it). Target the popup via its unique `shadow-sh-popup`
  // class — the trigger also carries `border-solid`.
  it('renders the popup with a solid border so it is visible against the background', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('combobox'));
    const popup = document.querySelector('.shadow-sh-popup');
    expect(popup).not.toBeNull();
    expect(popup.className).toContain('border-solid');
    expect(popup.className).toContain('border-line');
  });

  it('lets a compact trigger keep a wider menu through menuMinWidth', async () => {
    const user = userEvent.setup();
    render(<Harness menuMinWidth={280} />);
    await user.click(screen.getByRole('combobox'));
    expect(document.querySelector('.shadow-sh-popup').style.minWidth).toBe('280px');
  });

  it("hangs the menu from the trigger's left edge through menuAlign, and centers it without", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness menuAlign="start" />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox').closest('[data-align]')).toHaveAttribute('data-align', 'start');
    unmount();
    render(<Harness />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox').closest('[data-align]')).toHaveAttribute('data-align', 'center');
  });

  it('fixes the menu at menuWidth and caps it at menuMaxHeight, within the room the window leaves', async () => {
    const user = userEvent.setup();
    render(<Harness menuWidth={340} menuMaxHeight={380} />);
    await user.click(screen.getByRole('combobox'));
    const popup = document.querySelector('.shadow-sh-popup');
    expect(popup.style.width).toBe('340px');
    expect(popup.style.minWidth).toBe('340px');
    expect(popup.style.maxHeight).toBe('min(380px, var(--available-height, 380px))');
  });

  it('sets no width, floor or cap on the menu without those props', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('combobox'));
    const popup = document.querySelector('.shadow-sh-popup');
    expect(popup.getAttribute('style') ?? '').not.toMatch(/width|max-height/);
  });

  it('keeps the pinned last entries at the foot of a list that scrolls under the heading, still as options', async () => {
    const user = userEvent.setup();
    render(<Harness menuLabel="Sort" options={[
      ...OPTIONS.slice(0, 2),
      { separator: true, pinned: true },
      { value: 'more', label: 'More', pinned: true },
    ]} />);
    await user.click(screen.getByRole('combobox'));
    const list = screen.getByRole('listbox');
    expect(list.className).not.toContain('overflow-y-auto');
    expect(document.querySelector('.shadow-sh-popup').className).toContain('overflow-y-hidden');
    expect(list.contains(screen.getByText('Sort'))).toBe(false);
    const options = screen.getAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual(['Name', 'Date', 'More']);
    expect(list.children).toHaveLength(2);
    const [rows, foot] = list.children;
    expect(rows.className).toContain('overflow-y-auto');
    expect(options.slice(0, 2).every(option => rows.contains(option))).toBe(true);
    expect(foot.className).toContain('flex-none');
    expect(foot.children).toHaveLength(2);
    expect(foot.contains(options[2])).toBe(true);
  });

  it('scrolls the popup itself, with no foot, when no entry is pinned', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox').className).not.toContain('overflow-y-auto');
    expect(document.querySelector('.shadow-sh-popup').className).not.toContain('overflow-y-hidden');
    expect(screen.getByRole('listbox').querySelector('.overflow-y-auto')).toBeNull();
  });

  it("merges an option's textClassName and metaClassName over the row's own", async () => {
    const user = userEvent.setup();
    render(<Harness options={[{ value: 'name', label: 'Name', meta: 'A to Z', textClassName: 'flex-none', metaClassName: 'text-ink-3' }]} />);
    await user.click(screen.getByRole('combobox'));
    const meta = screen.getByText('A to Z');
    expect(meta.className).toContain('text-ink-3');
    expect(meta.className).not.toContain('text-ink-4');
    const text = within(screen.getByRole('listbox')).getByText('Name').parentElement;
    expect(text.className).toContain('flex-none');
    expect(text.className).not.toContain('flex-1');
  });

  it('adds menuItemClassName to every option row, pinned ones too, over the defaults', async () => {
    const user = userEvent.setup();
    render(<Harness menuItemClassName="py-[6px]" options={[{ value: 'name', label: 'Name' }, { value: 'more', label: 'More', pinned: true }]} />);
    await user.click(screen.getByRole('combobox'));
    for (const row of screen.getAllByRole('option')) {
      expect(row.className).toContain('py-[6px]');
      expect(row.className).not.toContain('py-[8px]');
    }
  });

  // Base UI 1.7.0 repointed `Select.Separator` from the generic Separator
  // (role="separator") at ListboxSeparator (role="presentation"): ARIA allows
  // only `option` and `group` children inside a `listbox`, so the old role was
  // itself the bug. Assert on the rendered divider instead, the way the popup
  // tests above target `.shadow-sh-popup`.
  it('renders a separator between option groups', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('combobox'));
    expect(document.querySelector('.shadow-sh-popup .h-px.bg-line')).not.toBeNull();
  });

  // A leading option `icon` renders inside the open list item (used to set a
  // mode entry like "All projects" apart from the real options) but is not
  // echoed into the closed trigger, which shows only the label.
  it('renders a leading icon on an option when provided', async () => {
    const user = userEvent.setup();
    const options = [
      { value: 'all', label: 'All projects', icon: <svg data-testid="opt-icon" /> },
      { separator: true },
      { value: 'analytics', label: 'analytics' },
    ];
    render(<Harness initial="all" options={options} />);

    // Not in the closed trigger.
    expect(screen.getByRole('combobox')).not.toContainElement(screen.queryByTestId('opt-icon'));

    await user.click(screen.getByRole('combobox'));
    const icon = screen.getByTestId('opt-icon');
    expect(icon).toBeInTheDocument();
    expect(icon.closest('[role="option"]')).toHaveTextContent('All projects');
  });

  it('supports a concise trigger with richer detail in the open menu', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial="remote"
        options={[{
          value: 'remote',
          label: 'Build computer',
          triggerLabel: 'Build computer',
          description: 'Linux · Ready',
          meta: 'Remote',
        }]}
      />,
    );

    expect(screen.getByRole('combobox')).toHaveTextContent('Build computer');
    expect(screen.queryByText('Linux · Ready')).not.toBeInTheDocument();
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: /Build computer/ })).toHaveTextContent('Linux · Ready');
    expect(screen.getByText('Remote')).toBeInTheDocument();
  });

  it('prefixes the pill variant with its label', () => {
    render(<Harness variant="pill" label="Sort by" initial="date" />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Sort by:Date');
  });

  it('lets domain controls reuse an established trigger treatment', () => {
    render(<Harness variant="unstyled" className="meta-pill" ariaLabel="Quiet picker" />);
    const trigger = screen.getByRole('combobox', { name: 'Quiet picker' });
    expect(trigger).toHaveClass('meta-pill');
    expect(trigger).not.toHaveClass('border-solid');
    expect(trigger.querySelector('.lucide-chevrons-up-down')).toBeInTheDocument();
  });

  it('shows a concise menu title only while the picker is open', async () => {
    const user = userEvent.setup();
    render(<Harness menuLabel="Permissions" ariaLabel="Coding permissions" />);

    expect(screen.queryByText('Permissions')).not.toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Coding permissions' }));

    expect(screen.getByText('Permissions')).toBeInTheDocument();
  });

  it('names the open list with ariaLabel, and the footer under it describes it', async () => {
    const user = userEvent.setup();
    const footer = 'Your pick stays for this project.';
    render(<Harness ariaLabel="Mode for this work item" menuFooter={<div className="note">{footer}</div>} />);
    await user.click(screen.getByRole('combobox', { name: 'Mode for this work item' }));
    const list = screen.getByRole('listbox', { name: 'Mode for this work item' });
    expect(list).toHaveAccessibleDescription(footer);
    expect(list).not.toContainElement(screen.getByText(footer));
    expect(screen.getByText(footer)).toHaveClass('note');
  });

  it('draws no footer, and describes the list with nothing, without menuFooter', async () => {
    const user = userEvent.setup();
    render(<Harness ariaLabel="Sort order" />);
    await user.click(screen.getByRole('combobox', { name: 'Sort order' }));
    const list = screen.getByRole('listbox', { name: 'Sort order' });
    expect(list).not.toHaveAttribute('aria-describedby');
    expect(list.parentElement?.lastElementChild).toBe(list);
  });
});

describe('Select over the desktop browser pane', () => {
  it('counts its popup as an overlay while it is open, through a close the caller cancels', async () => {
    const user = userEvent.setup();
    let keepOpen = true;
    const onOpenChange = (next, details) => {
      if (!next && keepOpen) details.cancel();
    };
    render(<><Harness onOpenChange={onOpenChange} /><OverlayProbe /></>);
    expect(screen.getByTestId('overlay')).toHaveTextContent('clear');

    await user.click(screen.getByRole('combobox'));
    expect(screen.getByTestId('overlay')).toHaveTextContent('open');

    // The caller cancels the close, so the popup stays and so does the count.
    await user.keyboard('{Escape}');
    expect(screen.getByRole('option', { name: 'Date' })).toBeInTheDocument();
    expect(screen.getByTestId('overlay')).toHaveTextContent('open');

    keepOpen = false;
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('overlay')).toHaveTextContent('clear');
  });
});
