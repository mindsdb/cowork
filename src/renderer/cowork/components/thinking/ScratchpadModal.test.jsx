import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { copyText } from '../../lib/clipboard';
import { ScratchpadModal } from './ScratchpadModal';

vi.mock('../../lib/clipboard', () => ({ copyText: vi.fn(async () => true) }));

function toolCallStep(overrides = {}) {
  return {
    id: 'step-1',
    label: 'test_tool',
    badge: 'Tool',
    icon: 'code',
    status: 'in_progress',
    startedAt: 1000,
    completedAt: null,
    data: { one_line_description: 'step 1 executing' },
    output: null,
    result: null,
    _isScratchpad: false,
    _isToolCall: true,
    _scratchpadTabId: 'tc_1',
    _toolUseId: 'tc_1',
    ...overrides,
  };
}

function scratchpadStep(overrides = {}) {
  return {
    id: 'sp-1',
    label: 'Running code',
    status: 'in_progress',
    startedAt: 1000,
    completedAt: null,
    data: { one_line_description: 'Doing the thing', code: 'print(1)' },
    output: 'ok',
    result: null,
    _isScratchpad: true,
    _isToolCall: false,
    _scratchpadTabId: 'pad_1',
    _toolUseId: 'sp_1',
    ...overrides,
  };
}

describe('ScratchpadModal — ENG-763 stage 2 fixes for generic tool-call steps', () => {
  it('gives each unrelated tool call its own pad instead of numbering them as steps of one', () => {
    // Three separate test_tool invocations — NOT three cells of one
    // session. Before the fix, all three shared _scratchpadTabId: null
    // and collapsed into one "Untitled" pad, showing "step 1/3" etc.
    const steps = [
      toolCallStep({ id: 'a', label: 'test_tool', _scratchpadTabId: 'tc_1', _toolUseId: 'tc_1' }),
      toolCallStep({ id: 'b', label: 'test_tool', _scratchpadTabId: 'tc_2', _toolUseId: 'tc_2' }),
      toolCallStep({ id: 'c', label: 'test_tool', _scratchpadTabId: 'tc_3', _toolUseId: 'tc_3' }),
    ];
    render(
      <ScratchpadModal open onClose={vi.fn()} steps={steps} focusStepId="a" />,
    );

    // Three independent tabs, not one shared pad.
    expect(screen.getAllByText('test_tool').length).toBeGreaterThanOrEqual(3);
    // Each pad has exactly one cell — never "step 1/3".
    expect(screen.getByText(/step 1\/1/)).toBeTruthy();
    expect(screen.queryByText(/step 1\/3/)).toBeNull();
    expect(screen.queryByText(/step 2\/3/)).toBeNull();
  });

  it('titles the modal after the tool, not "Scratchpad", when there are no scratchpad cells', () => {
    render(
      <ScratchpadModal
        open
        onClose={vi.fn()}
        steps={[toolCallStep()]}
        focusStepId="step-1"
      />,
    );
    expect(screen.queryByText('Scratchpad')).toBeNull();
    expect(screen.getAllByText('test_tool').length).toBeGreaterThan(0);
  });

  it('keeps the "Scratchpad" title when the active pad is a real scratchpad cell', () => {
    render(
      <ScratchpadModal
        open
        onClose={vi.fn()}
        steps={[scratchpadStep()]}
        focusStepId="sp-1"
      />,
    );
    expect(screen.getByText('Scratchpad')).toBeTruthy();
  });

  it('does not show an Arguments section for a tool call with no real arguments', () => {
    // data only carries our own live-progress bookkeeping field
    // (one_line_description) — not a real argument. Before the fix,
    // this rendered a non-empty "Arguments" section whose JSON was just that
    // internal field.
    render(
      <ScratchpadModal
        open
        onClose={vi.fn()}
        steps={[toolCallStep({ data: { one_line_description: 'step 1 executing' } })]}
        focusStepId="step-1"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Arguments' })).toBeNull();
  });

  it('still shows an Arguments section for a tool call that does have real arguments', () => {
    render(
      <ScratchpadModal
        open
        onClose={vi.fn()}
        steps={[toolCallStep({ data: { query: 'weather in Paris' } })]}
        focusStepId="step-1"
      />,
    );
    expect(screen.getByRole('button', { name: 'Arguments' })).toBeTruthy();
  });

  it('opens the parent tool pad when a ToolProgress row is focused, without making the row a cell (ENG-2981)', () => {
    const row = {
      id: 'row-1',
      label: 'Writing the page (step 3 of 4)',
      badge: 'ToolProgress',
      icon: 'code',
      status: 'in_progress',
      startedAt: 1000,
      completedAt: null,
      data: null,
      output: null,
      result: null,
      _isScratchpad: false,
      _isToolCall: false,
      _scratchpadTabId: 'tc_1',
    };
    render(
      <ScratchpadModal open onClose={vi.fn()} steps={[toolCallStep(), row]} focusStepId="row-1" />,
    );
    // The tool's pad is active (modal titled after the tool) and has one cell.
    expect(screen.getAllByText('test_tool').length).toBeGreaterThan(0);
    expect(screen.getByText(/step 1\/1/)).toBeTruthy();
    expect(screen.queryByText('Writing the page (step 3 of 4)')).toBeNull();
  });
});

describe('ScratchpadModal cell sections', () => {
  const numbered = (count, prefix = 'line') => Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`).join('\n');
  const renderCell = (overrides) => render(
    <ScratchpadModal open onClose={vi.fn()} steps={[scratchpadStep(overrides)]} focusStepId="sp-1" />,
  );
  const header = (name) => screen.getByRole('button', { name });
  const text = () => screen.getByRole('dialog').textContent;

  it('starts with the code closed and the output open, and folds each on its own', () => {
    renderCell({ data: { one_line_description: 'Doing the thing', code: 'answer = 42' }, output: 'the result' });
    expect(screen.queryByRole('switch')).toBeNull();
    expect(header('Code').getAttribute('aria-expanded')).toBe('false');
    expect(header('Output').getAttribute('aria-expanded')).toBe('true');
    expect(text()).not.toContain('answer = 42');
    expect(text()).toContain('the result');

    fireEvent.click(header('Code'));
    expect(text()).toContain('answer = 42');
    expect(text()).toContain('the result');

    fireEvent.click(header('Output'));
    expect(header('Output').getAttribute('aria-expanded')).toBe('false');
    expect(header('Code').getAttribute('aria-expanded')).toBe('true');
  });

  it('shows stderr without opening the code of a failed cell', () => {
    renderCell({ output: '', stderr: 'ValueError: nope' });
    expect(text()).toContain('ValueError: nope');
    expect(header('Code').getAttribute('aria-expanded')).toBe('false');
  });

  it('shows 30 lines of a long output until Show more is pressed', () => {
    renderCell({ output: numbered(31) });
    expect(text()).toContain('line 30');
    expect(text()).not.toContain('line 31');

    fireEvent.click(header('Show more'));
    expect(text()).toContain('line 31');

    fireEvent.click(header('Show less'));
    expect(text()).not.toContain('line 31');
  });

  it('does not count a trailing newline as a line', () => {
    renderCell({ output: `${numbered(30)}\n` });
    expect(text()).toContain('line 30');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('limits long code on its own, apart from the output', () => {
    renderCell({ data: { code: numbered(40, '# row') }, output: 'short' });
    fireEvent.click(header('Code'));
    expect(text()).toContain('# row 30');
    expect(text()).not.toContain('# row 31');
    fireEvent.click(header('Show more'));
    expect(text()).toContain('# row 40');
  });

  it('copies the whole section, cut or closed, and leaves it as it was', async () => {
    const code = numbered(40, '# row');
    const output = numbered(50);
    renderCell({ data: { code }, output });

    fireEvent.click(header('Copy output'));
    expect(copyText).toHaveBeenLastCalledWith(output);
    fireEvent.click(header('Copy code'));
    expect(copyText).toHaveBeenLastCalledWith(code);

    await waitFor(() => expect(screen.getAllByRole('status').map((el) => el.textContent)).toEqual(['Copied', 'Copied']));
    expect(header('Code').getAttribute('aria-expanded')).toBe('false');
    expect(header('Output').getAttribute('aria-expanded')).toBe('true');
    expect(text()).not.toContain('line 31');
  });

  it('says so when the copy fails', async () => {
    vi.mocked(copyText).mockResolvedValueOnce(false);
    renderCell({ output: 'short' });
    fireEvent.click(header('Copy output'));
    expect(await screen.findByText('Could not copy')).toBeTruthy();
  });
});

describe('ScratchpadModal layout by window width', () => {
  const renderAtWidth = (width) => {
    const original = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    try {
      render(<ScratchpadModal open onClose={vi.fn()} steps={[toolCallStep()]} focusStepId="step-1" />);
      return screen.getByRole('dialog');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
    }
  };

  it('stays a centred card in a tablet-width desktop window, clear of the macOS window buttons', () => {
    const dialog = renderAtWidth(800);
    expect(dialog.style.width).not.toBe('100vw');
    expect(dialog.style.borderRadius).toBe('14px');
  });

  it('fills the screen on a phone', () => {
    const dialog = renderAtWidth(500);
    expect(dialog.style.width).toBe('100vw');
  });
});
