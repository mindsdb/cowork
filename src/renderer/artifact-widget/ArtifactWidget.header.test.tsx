import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { fills, progress, folds } = vi.hoisted(() => ({ fills: [] as ((f: { text: string; send?: boolean }) => void)[], progress: [] as ((u: unknown) => void)[], folds: [] as (() => void)[] }));
const widgetWindow = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
vi.mock('../platform/host', () => ({ widgetWindow: (...a: unknown[]) => widgetWindow(...a), onWidgetFold: (cb: () => void) => { folds.push(cb); return () => {}; }, onWidgetFill: (cb: (f: { text: string; send?: boolean }) => void) => { fills.push(cb); return () => {}; }, onWidgetProgress: (cb: (u: unknown) => void) => { progress.push(cb); return () => {}; } }));
vi.mock('../cowork/components/artifact/ArtifactInlinePreview', () => ({
  ArtifactInlinePreview: ({ maxHeight }: { maxHeight: number }) => <div data-testid="frame" data-max={maxHeight} />,
}));

const { default: ArtifactWidget, progressShare, FOLD_MS } = await import('./ArtifactWidget');
const card = { title: 'Weekly numbers', artifact: { path: '/w/weekly.html' } };

beforeEach(() => widgetWindow.mockClear());

describe('a floating widget\'s header (ENG-5836, the owner\'s feedback)', () => {
  it('is a HUD strip: the title in small caps, then icon-only buttons with tooltips and names (ask, open, close)', async () => {
    render(<ArtifactWidget card={card} />);
    const header = screen.getByTestId('widget-header');
    expect(header).toHaveClass('aw-header');
    expect(screen.getByRole('heading', { name: 'Weekly numbers' })).toHaveAttribute('title', 'Weekly numbers');
    for (const name of ['Ask about this', 'Open in Cowork', 'Close']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAttribute('title', name);
      expect(button).toHaveTextContent('');
    }
    expect(screen.getByText('Weekly numbers')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(widgetWindow).toHaveBeenCalledWith('close');
    await userEvent.click(screen.getByRole('button', { name: 'Open in Cowork' }));
    expect(widgetWindow).toHaveBeenCalledWith('open');
  });

  it('"Ask about this" opens a field; what is typed goes to main, which routes it', async () => {
    render(<ArtifactWidget card={card} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ask about this' }));
    const field = screen.getByRole('textbox', { name: 'Ask about this' });
    expect(field).toHaveFocus();
    await userEvent.type(field, 'which number dropped most?{Enter}');
    expect(widgetWindow).toHaveBeenCalledWith('ask', { text: 'which number dropped most?' });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('the ask row: "Ask anything…", a send icon, Escape closes it; the ask button shows it is open', async () => {
    render(<ArtifactWidget card={card} />);
    const toggle = screen.getByRole('button', { name: 'Ask about this' });
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByPlaceholderText('Ask anything…')).toHaveFocus();
    await userEvent.type(screen.getByRole('textbox'), 'why{Escape}');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(widgetWindow).not.toHaveBeenCalledWith('ask', expect.anything());
    await userEvent.click(toggle);
    await userEvent.type(screen.getByRole('textbox'), 'what changed?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(widgetWindow).toHaveBeenCalledWith('ask', { text: 'what changed?' });
  });

  it('lets the frame grow past the chat\'s limit: the window fits itself to it', () => {
    render(<ArtifactWidget card={card} />);
    expect(Number(screen.getByTestId('frame').dataset.max)).toBeGreaterThan(640);
  });
});

// The owner's 03:43-03:50 smoke test (made-up titles).
describe('W2: the ask icon works in the real window', () => {
  it('opening the row asks main for focus (the panel never takes it by itself); closing gives it back', async () => {
    render(<ArtifactWidget card={card} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ask about this' }));
    expect(widgetWindow).toHaveBeenCalledWith('focus');
    await userEvent.click(screen.getByRole('button', { name: 'Ask about this' }));
    expect(widgetWindow).toHaveBeenCalledWith('blur');
  });
});

describe('W3: a change said by voice goes through the widget\'s own ask box', () => {
  it('is typed into the row where the person sees it, then sent to the widget\'s task; it never takes focus', async () => {
    vi.useFakeTimers();
    try {
      render(<ArtifactWidget card={card} />);
      act(() => fills.at(-1)!({ text: 'Make the bars blue' }));
      act(() => { vi.advanceTimersByTime(18 * 6); });
      expect((screen.getByRole('textbox', { name: 'Ask about this' }) as HTMLInputElement).value).toBe('Make t');
      act(() => { vi.advanceTimersByTime(18 * 20 + 500); });
      expect(widgetWindow).toHaveBeenCalledWith('ask', { text: 'Make the bars blue', task: true });
      expect(widgetWindow).not.toHaveBeenCalledWith('focus');
      expect(screen.queryByRole('textbox')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it('with send: false it is only typed, and stays in the row unsent', async () => {
    vi.useFakeTimers();
    try {
      render(<ArtifactWidget card={card} />);
      act(() => fills.at(-1)!({ text: 'add a weekly total', send: false }));
      act(() => { vi.advanceTimersByTime(18 * 30 + 500); });
      expect((screen.getByRole('textbox', { name: 'Ask about this' }) as HTMLInputElement).value).toBe('add a weekly total');
      expect(widgetWindow).not.toHaveBeenCalledWith('ask', expect.anything());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('W4: the generating window', () => {
  const making = { title: 'ACME · 2-WEEK SIGNUPS // COMPILING', artifact: { path: '' }, generating: true };
  it('streams the task\'s progress as timestamped lines with a bar, and no ask button', () => {
    render(<ArtifactWidget card={making} />);
    expect(screen.getByTestId('widget-generating')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ask about this' })).toBeNull();
    expect(screen.getByText('Waiting for the first update…')).toBeInTheDocument();
    act(() => progress.at(-1)!({ line: 'Reading the signups table', t: Date.UTC(2026, 11, 22, 3, 50, 7) }));
    act(() => progress.at(-1)!({ line: 'Drawing the chart', t: Date.UTC(2026, 11, 22, 3, 50, 9) }));
    expect(screen.getByText('03:50:07')).toBeInTheDocument();
    expect(screen.getByText('Drawing the chart')).toBeInTheDocument();
    expect(Number(screen.getByRole('progressbar').getAttribute('aria-valuenow'))).toBeGreaterThan(0);
  });
  // The owner's retest: a streamed message made a new line per chunk ("I'll" / "I'll check whether…" / …).
  it('a step that grows is one entry, updated in place; its end changes its look, not the list', () => {
    render(<ArtifactWidget card={making} />);
    const send = (entry: Record<string, unknown>, t = Date.UTC(2026, 11, 22, 3, 50, 7)) => act(() => progress.at(-1)!({ entry, status: 'running', t }));
    send({ key: 'note-1', kind: 'message', icon: 'note', text: "I'll", status: 'running' });
    send({ key: 'note-1', kind: 'message', icon: 'note', text: "I'll check whether Acme", status: 'running' }, Date.UTC(2026, 11, 22, 3, 50, 9));
    send({ key: 'note-1', kind: 'message', icon: 'note', text: "I'll check whether Acme and Zeta are public.", status: 'done' });
    send({ key: 's2', kind: 'skill', icon: 'cube', text: 'Loading the inline-pages skill', status: 'running' });
    send({ key: 's3', kind: 'code', icon: 'code', text: 'Look up tickers', status: 'running' });
    send({ key: 's3', kind: 'code', icon: 'code', text: 'Look up tickers', status: 'done' });
    const items = within(screen.getByTestId('widget-hud-lines')).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("I'll check whether Acme and Zeta are public.");
    expect(items[0].getAttribute('data-status')).toBe('done');
    // A later step began: the skill shows as done, never with the running dots (the owner's screenshot).
    expect(items[1].getAttribute('data-status')).toBe('done');
    expect(items[1].querySelector('.aw-gen-text')!.children).toHaveLength(0);
    expect(items[2]).toHaveClass('aw-gen-line--code');
    expect(items[2].getAttribute('data-status')).toBe('done');
    // Its time is the first it came at.
    expect(items[0].getAttribute('title')).toBe('03:50:07');
    // The bar counts steps, never words.
    expect(Number(screen.getByRole('progressbar').getAttribute('aria-valuenow'))).toBe(Math.round(progressShare(3) * 100));
  });
  it('dots only on the running newest entry, none of its own; the same message twice in a row is one entry', () => {
    render(<ArtifactWidget card={making} />);
    const send = (entry: Record<string, unknown>) => act(() => progress.at(-1)!({ entry, status: 'running', t: Date.UTC(2026, 11, 22, 3, 50, 7) }));
    send({ key: 'm1', kind: 'message', icon: 'note', text: "I'll build these as two separate widgets.", status: 'done' });
    send({ key: 'm1-final', kind: 'message', icon: 'note', text: "I'll build these as two separate widgets.", status: 'done' });
    send({ key: 's1', kind: 'skill', icon: 'cube', text: 'Loading the inline-pages skill..', status: 'done' });
    send({ key: 't1', kind: 'tool', icon: 'globe', text: 'Fetch prices...', status: 'running' });
    const items = within(screen.getByTestId('widget-hud-lines')).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("I'll build these as two separate widgets.");
    expect(items[1].querySelector('.aw-gen-text')!.textContent).toBe('Loading the inline-pages skill');
    expect(items[2].querySelector('.aw-gen-text')!.firstChild!.textContent).toBe('Fetch prices');
    expect(items[2].getAttribute('data-status')).toBe('running');
  });
  it('an older shell\'s lines still come one each, and a step\'s failure is no window failure', () => {
    render(<ArtifactWidget card={making} />);
    act(() => progress.at(-1)!({ line: 'Reading prices' }));
    act(() => progress.at(-1)!({ entry: { key: 'x', kind: 'tool', icon: 'globe', text: 'Fetch', status: 'failed' }, status: 'running' }));
    expect(within(screen.getByTestId('widget-hud-lines')).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('follows the newest entry while at the bottom, and stops following once scrolled up', () => {
    render(<ArtifactWidget card={making} />);
    const list = screen.getByTestId('widget-hud-lines');
    let height = 500;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 100 });
    act(() => progress.at(-1)!({ entry: { key: 'a', kind: 'message', icon: 'note', text: 'one', status: 'running' } }));
    expect(list.scrollTop).toBe(500);
    height = 700;
    act(() => progress.at(-1)!({ entry: { key: 'a', kind: 'message', icon: 'note', text: 'one, grown', status: 'running' } }));
    expect(list.scrollTop).toBe(700);
    // The person scrolls up: it stays.
    list.scrollTop = 100;
    fireEvent.scroll(list);
    height = 900;
    act(() => progress.at(-1)!({ entry: { key: 'b', kind: 'code', icon: 'code', text: 'two', status: 'running' } }));
    expect(list.scrollTop).toBe(100);
    // Back at the bottom: it follows again.
    list.scrollTop = 800;
    fireEvent.scroll(list);
    height = 1000;
    act(() => progress.at(-1)!({ entry: { key: 'c', kind: 'code', icon: 'code', text: 'three', status: 'running' } }));
    expect(list.scrollTop).toBe(1000);
  });
  it('on failure: the reason and a close button', async () => {
    render(<ArtifactWidget card={making} />);
    act(() => progress.at(-1)!({ status: 'failed', reason: 'The data source timed out.' }));
    expect(screen.getByRole('alert')).toHaveTextContent('The data source timed out.');
    const closes = screen.getAllByRole('button', { name: 'Close' });
    await userEvent.click(closes.at(-1)!);
    expect(widgetWindow).toHaveBeenCalledWith('close');
  });
});

describe('a change to a widget on screen (the owner\'s sine-of-x call)', () => {
  it('lays the update HUD over the widget at once, titled by the change, streaming its task', () => {
    render(<ArtifactWidget card={card} />);
    act(() => progress.at(-1)!({ overlay: 'start', title: 'Y = SIN(X) // UPDATING' }));
    expect(screen.getByRole('heading', { name: 'Y = SIN(X) // UPDATING' })).toBeTruthy();
    expect(screen.getByTestId('widget-updating')).toBeTruthy();
    // The widget stays under it.
    expect(screen.getByTestId('frame')).toBeTruthy();
    act(() => progress.at(-1)!({ line: 'Writing plot.html', t: Date.UTC(2026, 11, 22, 5, 8, 1) }));
    expect(screen.getByText('Writing plot.html')).toBeTruthy();
  });
  it('on failure: the reason over the old widget, which stays; dismissing shows it as it was', async () => {
    render(<ArtifactWidget card={card} />);
    act(() => progress.at(-1)!({ overlay: 'start', title: 'Y = SIN(X) // UPDATING' }));
    act(() => progress.at(-1)!({ status: 'failed', reason: 'It finished without a new version; the widget stays as it was.' }));
    expect(screen.getByRole('heading', { name: 'Y = SIN(X) // FAILED' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('without a new version');
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('widget-updating')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Weekly numbers' })).toBeTruthy();
    expect(screen.getByTestId('frame')).toBeTruthy();
  });
  it('a progress update with no change started changes nothing', () => {
    render(<ArtifactWidget card={card} />);
    act(() => progress.at(-1)!({ line: 'stray' }));
    expect(screen.queryByTestId('widget-updating')).toBeNull();
  });
});

// The owner: a click on the header opened Cowork. Only ↗, or a double-click, does; − folds it into the orb.
describe('the header and the minimize button', () => {
  it('a single click on the header does nothing; a double-click and the ↗ button open it in Cowork', async () => {
    widgetWindow.mockClear();
    render(<ArtifactWidget card={card} />);
    const header = screen.getByTestId('widget-header');
    await userEvent.click(screen.getByRole('heading', { name: 'Weekly numbers' }));
    expect(widgetWindow).not.toHaveBeenCalledWith('open');
    fireEvent.doubleClick(screen.getByRole('heading', { name: 'Weekly numbers' }));
    expect(widgetWindow).toHaveBeenCalledWith('open');
    widgetWindow.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Cowork' }));
    expect(widgetWindow).toHaveBeenCalledWith('open');
    // A double-click on a button is the button's, not the header's.
    widgetWindow.mockClear();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Close' }));
    expect(widgetWindow).not.toHaveBeenCalledWith('open');
    expect(header).toBeTruthy();
  });
  it('a drag on the header moves the window by the pointer\'s steps', () => {
    widgetWindow.mockClear();
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    render(<ArtifactWidget card={card} />);
    const header = screen.getByTestId('widget-header');
    fireEvent.pointerDown(header, { button: 0, pointerId: 1, screenX: 100, screenY: 100 });
    fireEvent.pointerMove(header, { pointerId: 1, screenX: 101, screenY: 100 });
    expect(frames).toHaveLength(0);
    fireEvent.pointerMove(header, { pointerId: 1, screenX: 120, screenY: 90 });
    frames.forEach((f) => f(0));
    expect(widgetWindow).toHaveBeenCalledWith('move', { dx: 20, dy: -10 });
    fireEvent.pointerUp(header, { pointerId: 1 });
    raf.mockRestore();
  });
  it('− folds the panel into its dot, then main minimizes the window; shown again, it unfolds', () => {
    vi.useFakeTimers();
    widgetWindow.mockClear();
    render(<ArtifactWidget card={card} />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    const panel = document.querySelector('.aw-panel')!;
    expect(panel.getAttribute('data-fold')).toBe('folding');
    expect(widgetWindow).not.toHaveBeenCalledWith('minimize');
    act(() => { vi.advanceTimersByTime(FOLD_MS); });
    expect(widgetWindow).toHaveBeenCalledWith('minimize');
    expect(panel.getAttribute('data-fold')).toBe('folded');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(panel.getAttribute('data-fold')).toBe('unfolding');
    act(() => { vi.advanceTimersByTime(FOLD_MS); });
    expect(panel.getAttribute('data-fold')).toBe('none');
    vi.useRealTimers();
  });
  it('"minimize the widget" by voice: the same fold as its −, then main minimizes the window', () => {
    vi.useFakeTimers();
    widgetWindow.mockClear();
    folds.length = 0;
    render(<ArtifactWidget card={card} />);
    act(() => { folds.at(-1)!(); });
    expect(document.querySelector('.aw-panel')!.getAttribute('data-fold')).toBe('folding');
    act(() => { vi.advanceTimersByTime(FOLD_MS); });
    expect(widgetWindow).toHaveBeenCalledWith('minimize');
    vi.useRealTimers();
  });
  it('with reduced motion it only fades, quickly', () => {
    vi.useFakeTimers();
    const mm = vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
    widgetWindow.mockClear();
    render(<ArtifactWidget card={card} />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(document.querySelector('.aw-panel')!.classList.contains('aw-panel--still')).toBe(true);
    act(() => { vi.advanceTimersByTime(150); });
    expect(widgetWindow).toHaveBeenCalledWith('minimize');
    mm.mockRestore();
    vi.useRealTimers();
  });
});
