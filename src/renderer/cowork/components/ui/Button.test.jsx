import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Button from './Button';

describe('Button', () => {
  it.each([
    ['marker', 'position-marker'],
    ['voice-orb', 'voice-orb'],
    ['tab', 'tab-trigger'],
    ['inline-edit', 'inline-edit-trigger'],
    ['preview', 'preview-trigger'],
    ['scrim', 'panel-scrim'],
    ['badge', 'badge-trigger'],
    ['hint', 'hint-trigger'],
    ['menu-item', 'menu-item'],
    ['meta-pill', 'meta-pill'],
    ['mobile-section', 'mshell-accordion__head'],
    ['send', 'send-btn'],
  ])('keeps %s geometry and native keyboard behavior', async (variant, base) => {
    const user = userEvent.setup();
    const activate = vi.fn();
    const submit = vi.fn((event) => event.preventDefault());
    render(
      <form onSubmit={submit}>
        <Button variant={variant} className="extra" onClick={activate}>Run</Button>
        <Button variant={variant} disabled onClick={activate}>Unavailable</Button>
      </form>,
    );
    const action = screen.getByRole('button', { name: 'Run' });
    expect(action).toHaveClass(base, 'extra', { exact: true });
    await user.tab();
    expect(action).toHaveFocus();
    await user.keyboard('{Enter} ');
    await user.click(screen.getByRole('button', { name: 'Unavailable' }));
    expect(activate).toHaveBeenCalledTimes(2);
    expect(submit).not.toHaveBeenCalled();
  });

  it('forwards disclosure state and toggles once per keyboard activation', async () => {
    const user = userEvent.setup();
    const toggle = vi.fn();
    const trigger = (expanded) => (
      <Button variant="disclosure" aria-expanded={expanded} aria-controls="details" onClick={toggle}>
        Details
      </Button>
    );
    const { rerender } = render(trigger(false));
    const action = screen.getByRole('button', { expanded: false });
    expect(action).toHaveAttribute('aria-controls', 'details');
    await user.tab();
    await user.keyboard('{Enter}');
    rerender(trigger(true));
    expect(screen.getByRole('button', { expanded: true })).toHaveFocus();
    await user.keyboard(' ');
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it('keeps a swapped-out send action out of the tab order', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Button variant="send" aria-hidden tabIndex={-1}>Send</Button>
        <Button variant="send">Call</Button>
      </>,
    );
    await user.tab();
    expect(screen.getByRole('button', { name: 'Call' })).toHaveFocus();
  });

  it('keeps inline actions keyboard accessible without submitting the enclosing form', async () => {
    const user = userEvent.setup();
    const activate = vi.fn();
    const submit = vi.fn((event) => event.preventDefault());
    render(
      <form onSubmit={submit}>
        Read <Button variant="link" onClick={activate}>details</Button> or
        <Button variant="link" disabled onClick={activate}>retry</Button>.
      </form>,
    );
    const details = screen.getByRole('button', { name: 'details' });
    expect(details).toHaveClass('btn', 'link');
    await user.tab();
    expect(details).toHaveFocus();
    await user.keyboard('{Enter} ');
    expect(activate).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'retry' })).toBeDisabled();
    expect(submit).not.toHaveBeenCalled();
  });

  it('renders a type="button" by default (never submits a form by accident)', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button');
  });

  it('composes classes from variant/size/flags; md adds no size token, default variant is explicit', () => {
    render(<Button>Plain</Button>);
    expect(screen.getByRole('button', { name: 'Plain' })).toHaveClass('btn', 'default', { exact: true });

    render(
      <Button variant="danger" size="sm" icon block className="extra" aria-label="Del">
        x
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Del' });
    for (const cls of ['btn', 'danger', 'sm', 'icon', 'block', 'extra']) {
      expect(btn).toHaveClass(cls);
    }
  });

  it('emits the dense xxs size token', () => {
    render(<Button size="xxs" icon aria-label="Pin">x</Button>);
    expect(screen.getByRole('button', { name: 'Pin' })).toHaveClass('btn', 'default', 'xxs', 'icon', { exact: true });
  });

  it('falls back to default variant/size on unknown values instead of leaking junk classes', () => {
    render(<Button variant="sparkly" size="xxl">Odd</Button>);
    expect(screen.getByRole('button', { name: 'Odd' })).toHaveClass('btn', 'default', { exact: true });
  });

  it('renders danger-solid (escalated destructive) as one variant class, not a compound', () => {
    render(<Button variant="danger-solid">Delete permanently</Button>);
    expect(screen.getByRole('button', { name: 'Delete permanently' })).toHaveClass('btn', 'danger-solid', { exact: true });
  });

  it('forwards rest props: click handlers fire, disabled blocks them', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <>
        <Button onClick={onClick}>Go</Button>
        <Button onClick={onClick} disabled>
          Frozen
        </Button>
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Frozen' }));
    expect(onClick).toHaveBeenCalledTimes(1); // unchanged
    expect(screen.getByRole('button', { name: 'Frozen' })).toBeDisabled();
  });

  it('forwards its ref to the underlying <button> (so it can back a Base UI Menu trigger)', () => {
    const ref = { current: null };
    render(<Button ref={ref}>Trigger</Button>);
    const btn = screen.getByRole('button', { name: 'Trigger' });
    expect(ref.current).toBe(btn);
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
  });
});
