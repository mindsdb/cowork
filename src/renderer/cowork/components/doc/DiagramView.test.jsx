// A doc's diagram: the picture, what shows while it is drawn, and what shows
// when it can't be. Mermaid is a stand-in here; the doc-canvas browser tests
// draw for real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const draw = vi.hoisted(() => ({ drawMermaid: vi.fn() }));
vi.mock('../markdown/drawMermaid', async (importOriginal) => ({ ...(await importOriginal()), drawMermaid: draw.drawMermaid }));

import DiagramView, { DocThemeContext } from './DiagramView';

const svg = (name) => `<svg viewBox="0 0 40 20"><text>${name}</text></svg>`;
const picture = () => decodeURIComponent(screen.getByRole('img', { name: 'Diagram' }).getAttribute('src'));
/** Each draw waits here until the test finishes it. */
let calls;

beforeEach(() => {
  calls = [];
  draw.drawMermaid.mockReset().mockImplementation((source, opts) => new Promise((resolve, reject) => {
    calls.push({ source, opts, resolve: () => act(async () => resolve(svg(source))), fail: (m) => act(async () => reject(new Error(m))) });
  }));
});
afterEach(() => { delete document.body.dataset.theme; });

describe('DiagramView', () => {
  it('shows a loading line, then the picture as an image', async () => {
    const { container } = render(<DiagramView source="flow one" />);
    expect(screen.getByRole('status')).toHaveTextContent('Drawing diagram…');
    expect(calls[0].opts).toMatchObject({ forDoc: true, theme: { fontBody: expect.stringContaining('BlinkMacSystemFont') } });
    await calls[0].resolve();
    expect(picture()).toContain('flow one');
    expect(screen.getByRole('img')).toHaveAttribute('width', '40');
    expect(container.querySelector('svg')).toBeNull();
  });

  it('keeps the picture while a new source is drawn, and drops a late one', async () => {
    const { rerender } = render(<DiagramView source="keep one" />);
    await calls[0].resolve();
    rerender(<DiagramView source="keep two" />);
    expect(picture()).toContain('keep one');
    rerender(<DiagramView source="keep three" />);
    expect(calls[1].opts.signal.aborted).toBe(true);
    await calls[2].resolve();
    await calls[1].resolve();
    expect(picture()).toContain('keep three');
  });

  it('shows a picture drawn before at once, without drawing it again', async () => {
    const first = render(<DiagramView source="again" />);
    await calls[0].resolve();
    first.unmount();
    render(<DiagramView source="again" />);
    expect(picture()).toContain('again');
    expect(calls).toHaveLength(1);
  });

  it('draws again in the other theme', async () => {
    render(<DiagramView source="themed" />);
    await calls[0].resolve();
    await act(async () => { document.body.dataset.theme = 'dark'; });
    expect(calls).toHaveLength(2);
    expect(calls[1].opts.theme.dark).toBe(true);
  });

  it('draws again when the doc\'s saved theme changes, and only then', async () => {
    const at = (theme, scheme) => (
      <div data-scheme={scheme}>
        <DocThemeContext.Provider value={theme}><DiagramView source="doc theme" /></DocThemeContext.Provider>
      </div>
    );
    const { rerender } = render(at({ background: '#ffffff' }, 'light'));
    rerender(at({ background: '#ffffff' }, 'light')); // a save returns an equal theme in a new object
    expect(calls).toHaveLength(1);
    await calls[0].resolve();
    rerender(at({ background: '#101010' }, 'dark'));
    expect(calls).toHaveLength(2);
    expect(calls[1].opts.theme.dark).toBe(true);
  });

  it('says where a source is wrong, above the source', async () => {
    render(<DiagramView source="flow A[" />);
    await calls[0].fail('Parse error on line 2:\n...A[\n---^');
    expect(screen.getByRole('status')).toHaveTextContent('This diagram can’t be drawn: Parse error on line 2');
    expect(screen.getByText('flow A[')).toBeInTheDocument();
  });

  it.each([
    ['   ', 'The diagram is empty'],
    [`flowchart LR\n${'x'.repeat(20_000)}`, 'The specification is larger than 20 KB'],
  ])('does not draw a source it refuses', (source, message) => {
    render(<DiagramView source={source} />);
    expect(screen.getByRole('status')).toHaveTextContent(message);
    expect(calls).toHaveLength(0);
  });

  it('draws a diagram of any number of nodes', () => {
    render(<DiagramView source={`flowchart TD\n${Array.from({ length: 150 }, (_, i) => `n${i} --> n${i + 1}`).join('\n')}`} />);
    expect(calls).toHaveLength(1);
  });

  it('shows the source when the browser cannot show the picture', async () => {
    render(<DiagramView source="broken picture" />);
    await calls[0].resolve();
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByRole('status')).toHaveTextContent('This diagram can’t be drawn.');
    expect(screen.getByText('broken picture')).toBeInTheDocument();
  });
});
