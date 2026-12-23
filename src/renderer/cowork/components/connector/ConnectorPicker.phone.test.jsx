// On a phone the directory opens on the list: the search box doesn't take the
// caret, which would bring the keyboard up over the connectors at once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';

vi.mock('../../api', () => ({
  fetchConnectors: vi.fn(async () => [{ id: 'gmail', label: 'Gmail', category: 'communication' }]),
  fetchCanBuildCustomConnector: vi.fn(async () => false),
}));
vi.mock('../../../platform/host', () => ({ host: { openExternal: vi.fn() } }));

import ConnectorPicker from './ConnectorPicker';

const setWidth = (width) => act(() => { window.innerWidth = width; window.dispatchEvent(new Event('resize')); });
const nextFrame = () => act(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));

let wide;
beforeEach(() => { wide = window.innerWidth; });
afterEach(() => setWidth(wide));

describe('ConnectorPicker search box', () => {
  it('waits for a tap on a phone', async () => {
    setWidth(390);
    render(<ConnectorPicker open onPick={vi.fn()} onClose={vi.fn()} />);
    await screen.findByText('Gmail');
    await nextFrame();
    const box = screen.getByRole('textbox', { name: /search/i });
    expect(box).not.toHaveFocus();
    // Big enough that iOS doesn't zoom the page into it.
    expect(box.className).toMatch(/max-sm:!?text-\[16px\]/);
  });

  it('takes the caret on a wide screen', async () => {
    setWidth(1280);
    render(<ConnectorPicker open onPick={vi.fn()} onClose={vi.fn()} />);
    await screen.findByText('Gmail');
    await nextFrame();
    expect(screen.getByRole('textbox', { name: /search/i })).toHaveFocus();
  });
});
