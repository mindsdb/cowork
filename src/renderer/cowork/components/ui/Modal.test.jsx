import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Modal, ModalBody, ModalFooter, ModalHeader, ModalToolbar } from './Modal';

// Pins the shared modal pattern: header X, a pinned toolbar, and a footer
// with Cancel on the left edge and the actions on the right.

function renderModal({ dismissible, onClose = vi.fn() } = {}) {
  render(
    <Modal open onClose={onClose} labelledBy="t" dismissible={dismissible}>
      <ModalHeader id="t" title="Edit thing" onClose={onClose} />
      <ModalToolbar><span>Tabs</span></ModalToolbar>
      <ModalBody>Body</ModalBody>
      <ModalFooter cancel={<button type="button" onClick={onClose}>Cancel</button>}>
        <button type="button">Save draft</button>
        <button type="button">Save</button>
      </ModalFooter>
    </Modal>,
  );
  return onClose;
}

describe('ModalFooter', () => {
  it('puts cancel on the left and the actions together on the right, primary last', async () => {
    renderModal();
    await screen.findByRole('dialog');

    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const secondary = screen.getByRole('button', { name: 'Save draft' });
    const primary = screen.getByRole('button', { name: 'Save' });
    const footer = cancel.parentElement;

    expect(footer.style.justifyContent).toBe('space-between');
    expect(footer.firstElementChild).toBe(cancel);
    expect(secondary.parentElement).toBe(primary.parentElement);
    expect(secondary.parentElement.parentElement).toBe(footer);
    expect(primary.parentElement.lastElementChild).toBe(primary);
  });

  it('keeps the legacy right-aligned layout when there is no cancel', async () => {
    render(
      <Modal open onClose={() => {}} ariaLabel="x">
        <ModalFooter><button type="button">OK</button></ModalFooter>
      </Modal>,
    );
    await screen.findByRole('dialog');
    expect(screen.getByRole('button', { name: 'OK' }).parentElement.style.justifyContent).toBe('flex-end');
  });
});

describe('Modal dismissible', () => {
  it('shows the header X and closes on it and on Escape by default', async () => {
    const onClose = renderModal();
    await screen.findByRole('dialog');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  });

  // A double click on a button that opens a dialog lands its second press on
  // the dialog's viewport. That press doesn't close the dialog; a press of its
  // own does. This dialog stays open, so both presses reach it.
  it('closes on a click outside, but not on the second press of a double click', async () => {
    const onClose = renderModal();
    const viewport = (await screen.findByRole('dialog')).parentElement;
    const user = userEvent.setup({ delay: null });

    await user.pointer([{ keys: '[MouseLeft]', target: viewport }, { keys: '[MouseLeft]', target: viewport }]);
    expect(onClose).toHaveBeenCalledTimes(1);

    await new Promise((r) => setTimeout(r, 600));
    await user.pointer({ keys: '[MouseLeft]', target: viewport });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('hides the X and ignores Escape when not dismissible', async () => {
    const onClose = renderModal({ dismissible: false });
    await screen.findByRole('dialog');

    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await new Promise((r) => setTimeout(r));
    expect(onClose).not.toHaveBeenCalled();
  });
});

function ClosedByOpeningCommit() {
  const [open, setOpen] = useState(false);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- Reproduce a dialog closed by the effect of its opening commit.
  useEffect(() => { if (open) setOpen(false); }, [open]);
  return <>
    <button type="button" onClick={() => setOpen(true)}>Open</button>
    <Modal open={open} onClose={() => setOpen(false)} ariaLabel="Probe"><p>Body</p></Modal>
  </>;
}

describe('Modal stranded-close guard', () => {
  // happy-dom has no getAnimations, so Base UI unmounts on close without its
  // animation wait. The stub routes close through that wait, as in Chromium.
  beforeEach(() => { Element.prototype.getAnimations = () => []; });
  afterEach(() => { delete Element.prototype.getAnimations; });

  it('unmounts a dialog that an effect of its opening commit closed', async () => {
    render(<ClosedByOpeningCommit />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull(), { timeout: 1000 });
  });

  it('leaves a dialog reopened before the guard fires mounted, without remounting it', async () => {
    const modal = (open) => <Modal open={open} onClose={() => {}} ariaLabel="Probe"><p>Body</p></Modal>;
    const { rerender } = render(modal(true));
    rerender(modal(false));
    rerender(modal(true));
    const dialog = screen.getByRole('dialog', { name: 'Probe' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(dialog.isConnected).toBe(true);
    expect(dialog).toHaveAttribute('data-open');
  });

  it('dims the dialog under a nested one only when asked', () => {
    const backdrops = () => [...document.querySelectorAll('div')].filter((d) => d.style.background === 'rgba(0, 0, 0, 0.45)').length;
    const nested = (dim) => render(
      <Modal open ariaLabel="Outer"><Modal open ariaLabel="Inner" backdropWhenNested={dim}><p>Inner</p></Modal></Modal>,
    );
    const { unmount } = nested(false);
    expect(backdrops()).toBe(1);
    unmount();
    nested(true);
    expect(backdrops()).toBe(2);
  });
});

// On a phone a centered md/lg modal is a full-screen sheet that follows the
// keyboard (.modal-sheet in globals.css); confirmations stay cards.
describe('Modal on a phone', () => {
  let wide;
  const setWidth = (width) => { window.innerWidth = width; window.dispatchEvent(new Event('resize')); };
  beforeEach(() => { wide = window.innerWidth; });
  afterEach(() => setWidth(wide));

  const popup = async () => (await screen.findByRole('dialog'));

  it('makes an md modal a sheet', async () => {
    setWidth(390);
    render(<Modal open onClose={vi.fn()} ariaLabel="Directory" size="md"><ModalBody>Body</ModalBody></Modal>);
    expect(await popup()).toHaveClass('modal-sheet');
  });

  it('keeps a small modal a card', async () => {
    setWidth(390);
    render(<Modal open onClose={vi.fn()} ariaLabel="Sure?" size="sm"><ModalBody>Body</ModalBody></Modal>);
    expect(await popup()).not.toHaveClass('modal-sheet');
  });

  it('keeps an md modal a card on a wide screen', async () => {
    setWidth(1280);
    render(<Modal open onClose={vi.fn()} ariaLabel="Directory" size="md"><ModalBody>Body</ModalBody></Modal>);
    expect(await popup()).not.toHaveClass('modal-sheet');
  });
});

describe('Modal focus return', () => {
  /* A row the keyboard focused, with tabIndex -1, that holds a button, and
     a dialog that opens over it while it has focus, as a shortcut opens one. */
  function RowAndDialog({ onPress }) {
    const [open, setOpen] = useState(false);
    useEffect(() => {
      const shortcut = (event) => { if (event.key === 'o') setOpen(true); };
      document.addEventListener('keydown', shortcut);
      return () => document.removeEventListener('keydown', shortcut);
    }, []);
    return <>
      <div role="group" aria-label="Row" tabIndex={-1}>
        <button type="button" onClick={onPress}>Sign off</button>
      </div>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      {open && <Modal open onClose={() => setOpen(false)} ariaLabel="Confirm">
        <button type="button" onClick={() => setOpen(false)}>Cancel</button>
      </Modal>}
    </>;
  }

  it.each(['{Escape}', '{Enter}'])('gives focus back to a row it opened over, not to the button inside it (%s)', async (close) => {
    const onPress = vi.fn();
    render(<RowAndDialog onPress={onPress} />);
    const row = screen.getByRole('group', { name: 'Row' });
    row.focus();
    await userEvent.keyboard('o');
    expect(await screen.findByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.keyboard(close);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(row).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    expect(onPress).not.toHaveBeenCalled();
  });

  it('gives focus back to a tabbable opener as Base UI does', async () => {
    render(<RowAndDialog onPress={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus());
  });
});
