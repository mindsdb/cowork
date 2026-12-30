// The smaller blocks: a code block follows changes made elsewhere, keeps what
// is typed into it, and its "Copied" note does not outlive it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CodeBlock, DocImageLoader, ImageBlock, MetricsBlock } from './blocks';
import { PendingEdits } from './useSaveIndicator';
import { TogetherContext } from './coedit/TogetherContext';
import { DOC_CODE_MAX_CHARS } from '../markdown/hljs';

// What the picture is drawn from; drawing it is DiagramView's own test.
vi.mock('./DiagramView', () => ({ default: ({ source }) => <div data-testid="picture">{source}</div> }));

afterEach(() => { vi.useRealTimers(); });

const code = (extra) => ({ id: 'b_c', type: 'code', language: 'js', code: 'let a = 1;', ...extra });

describe('CodeBlock', () => {
  it('shows a language the agent sets', () => {
    // Found in review: the language box read its value once, so a change from
    // the agent or another window never showed.
    const { rerender } = render(<CodeBlock block={code()} editable onOps={() => {}} />);
    expect(screen.getByRole('combobox', { name: 'Code language' })).toHaveValue('js');
    rerender(<CodeBlock block={code({ language: 'python' })} editable onOps={() => {}} />);
    expect(screen.getByRole('combobox', { name: 'Code language' })).toHaveValue('python');
  });

  it('keeps the language being typed, and saves it on leaving', () => {
    const onOps = vi.fn();
    const { rerender } = render(<CodeBlock block={code()} editable onOps={onOps} />);
    const lang = screen.getByRole('combobox', { name: 'Code language' });
    fireEvent.focus(lang);
    fireEvent.change(lang, { target: { value: 'ts' } });
    rerender(<CodeBlock block={code({ code: 'let b = 2;' })} editable onOps={onOps} />);
    expect(lang).toHaveValue('ts');
    fireEvent.blur(lang);
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_c', set: { language: 'ts' } }]);
  });

  it('saves nothing when the language did not change', () => {
    const onOps = vi.fn();
    render(<CodeBlock block={code()} editable onOps={onOps} />);
    const lang = screen.getByRole('combobox', { name: 'Code language' });
    fireEvent.focus(lang);
    fireEvent.blur(lang);
    expect(onOps).not.toHaveBeenCalled();
  });

  it('saves the code on leaving it', () => {
    const onOps = vi.fn();
    render(<CodeBlock block={code()} editable onOps={onOps} />);
    const box = screen.getByRole('textbox', { name: 'Code' });
    fireEvent.change(box, { target: { value: 'let a = 2;' } });
    fireEvent.blur(box);
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_c', set: { code: 'let a = 2;' } }]);
  });

  it('says typed code is waiting until it is saved', () => {
    const onPendingChange = vi.fn();
    render(
      <PendingEdits.Provider value={onPendingChange}>
        <CodeBlock block={code()} editable onOps={() => {}} />
      </PendingEdits.Provider>,
    );
    const box = screen.getByRole('textbox', { name: 'Code' });
    fireEvent.change(box, { target: { value: 'let a = 2;' } });
    fireEvent.change(box, { target: { value: 'let a = 3;' } });
    expect(onPendingChange.mock.calls.map((c) => c[1])).toEqual([true]);
    fireEvent.blur(box);
    expect(onPendingChange.mock.calls.map((c) => c[1])).toEqual([true, false]);
  });

  it('saves code typed just before it goes away', () => {
    // Found in review: code was saved only on blur, so closing the doc from
    // the keyboard (or the block re-rendering) right after typing lost it.
    const onOps = vi.fn();
    const onPendingChange = vi.fn();
    const { unmount } = render(
      <PendingEdits.Provider value={onPendingChange}>
        <CodeBlock block={code()} editable onOps={onOps} />
      </PendingEdits.Provider>,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'let a = 2;' } });
    unmount();
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_c', set: { code: 'let a = 2;' } }]);
    expect(onPendingChange).toHaveBeenLastCalledWith(expect.any(String), false);
  });

  it('saves nothing as it goes when nothing was typed', () => {
    const onOps = vi.fn();
    const { unmount } = render(<CodeBlock block={code()} editable onOps={onOps} />);
    unmount();
    expect(onOps).not.toHaveBeenCalled();
  });

  it('says Copied for a moment, and leaves no timer behind when it goes', async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    const { unmount } = render(<CodeBlock block={code()} editable onOps={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy code' })); });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('let a = 1;');
    expect(screen.getByText('Copied')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1300); });
    expect(screen.queryByText('Copied')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy code' })); });
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  const layer = (container) => container.querySelector('.doc-code__hl');
  const box = () => screen.getByRole('textbox', { name: 'Code' });

  it('colours code in a language the page colours, alias or not', () => {
    for (const language of ['python', 'py', 'PY']) {
      const { container, unmount } = render(
        <CodeBlock block={code({ language, code: 'def f():\n    return 1' })} editable onOps={() => {}} />,
      );
      expect(layer(container).querySelector('.hljs-keyword')).toHaveTextContent('def');
      expect(box()).toHaveClass('doc-code__text--hl');
      unmount();
    }
  });

  it('leaves code plain where the page does', () => {
    const bom = String.fromCharCode(0xfeff);
    for (const extra of [
      { language: 'java' }, { language: 'svg' }, { language: 'mjs' }, { language: '' },
      { code: 'a = 1\r\nb = 2', language: 'python' },
      { code: `${bom}x = 1`, language: 'python' },
      { code: 'x'.repeat(DOC_CODE_MAX_CHARS + 1), language: 'python' },
    ]) {
      const { container, unmount } = render(<CodeBlock block={code(extra)} editable onOps={() => {}} />);
      expect(layer(container)).toBeNull();
      expect(box()).not.toHaveClass('doc-code__text--hl');
      unmount();
    }
  });

  it('counts the limit in code points', () => {
    const emoji = String.fromCodePoint(0x1f600);
    const { container } = render(
      <CodeBlock block={code({ language: 'python', code: emoji.repeat(DOC_CODE_MAX_CHARS) })} editable onOps={() => {}} />,
    );
    expect(layer(container)).not.toBeNull();
  });

  it('colours what is typed, before it is saved', () => {
    const { container } = render(<CodeBlock block={code({ language: 'python', code: '' })} editable onOps={() => {}} />);
    fireEvent.change(box(), { target: { value: 'return 1' } });
    expect(layer(container).textContent).toBe('return 1');
    expect(layer(container).querySelector('.hljs-keyword')).toHaveTextContent('return');
  });

  it('colours code as soon as a language is typed in its box', () => {
    const { container } = render(<CodeBlock block={code({ language: '', code: 'x = 1' })} editable onOps={() => {}} />);
    const lang = screen.getByRole('combobox', { name: 'Code language' });
    fireEvent.focus(lang);
    fireEvent.change(lang, { target: { value: 'py' } });
    expect(layer(container)).not.toBeNull();
  });

  it('moves the colours with the code when the box scrolls sideways', () => {
    const { container } = render(<CodeBlock block={code({ language: 'js' })} editable onOps={() => {}} />);
    box().scrollLeft = 40;
    fireEvent.scroll(box());
    expect(layer(container).scrollLeft).toBe(40);
  });

  it('moves the colours with the code when the box scrolls vertically', () => {
    const { container } = render(<CodeBlock block={code({ language: 'js' })} editable onOps={() => {}} />);
    box().scrollTop = 8;
    fireEvent.scroll(box());
    expect(layer(container).scrollTop).toBe(8);
  });

  it('adds the scrollbar height to the box height', () => {
    render(<CodeBlock block={code({ language: 'js' })} editable onOps={() => {}} />);
    const el = box();
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 50 });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, value: 58 });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 50 });
    fireEvent.change(el, { target: { value: 'a much longer line of code' } });
    expect(el.style.height).toBe('58px');
  });

  it('colours code without the right to edit it too', () => {
    const { container } = render(<CodeBlock block={code({ language: 'js' })} editable={false} onOps={() => {}} />);
    expect(layer(container)).not.toBeNull();
  });

  it('suggests the languages it colours', () => {
    const { container } = render(<CodeBlock block={code()} editable onOps={() => {}} />);
    const lang = screen.getByRole('combobox', { name: 'Code language' });
    const list = container.querySelector(`datalist#${CSS.escape(lang.getAttribute('list'))}`);
    expect([...list.querySelectorAll('option')].map((o) => o.value)).toEqual([
      'bash', 'shell', 'css', 'diff', 'dockerfile', 'go', 'javascript', 'json', 'markdown',
      'python', 'rust', 'sql', 'typescript', 'xml', 'html', 'yaml', 'mermaid',
    ]);
  });
});

describe('MetricsBlock', () => {
  it('saves one figure of several', () => {
    const onOps = vi.fn();
    const block = { id: 'b_m', type: 'metrics', items: [{ label: 'ARR', value: '$4M', delta: '+8%', tone: 'good' }, { label: 'Churn', value: '2%' }] };
    render(<MetricsBlock block={block} editable onOps={onOps} />);
    const value = screen.getByText('$4M');
    value.focus();
    value.textContent = '$5M';
    fireEvent.input(value);
    fireEvent.blur(value);
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_m', set: { items: [{ ...block.items[0], value: '$5M' }, block.items[1]] } }]);
  });
});


describe('ImageBlock', () => {
  it('shows an image beside the doc from what the loader fetched, and a web image as it is', async () => {
    const blob = new Blob(['png'], { type: 'image/png' });
    const load = vi.fn((src) => (src.startsWith('images/') ? Promise.resolve(blob) : null));
    URL.createObjectURL = vi.fn(() => 'blob:local-1');
    URL.revokeObjectURL = vi.fn();
    const { unmount } = render(
      <DocImageLoader.Provider value={load}>
        <ImageBlock block={{ id: 'b_i', type: 'image', src: 'images/abc.png', alt: 'Logo' }} editable={false} onOps={() => {}} />
        <ImageBlock block={{ id: 'b_w', type: 'image', src: 'https://example.com/a.png', alt: 'Web' }} editable={false} onOps={() => {}} />
      </DocImageLoader.Provider>,
    );
    expect(await screen.findByRole('img', { name: 'Logo' })).toHaveAttribute('src', 'blob:local-1');
    expect(screen.getByRole('img', { name: 'Web' })).toHaveAttribute('src', 'https://example.com/a.png');
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-1');
  });

  it('asks a loader that keeps no requests once per image, however often the block renders', async () => {
    // A loader that makes a new request every call, each blob a new URL: asked on every
    // render, showing one image would set off the next fetch, forever.
    let made = 0;
    const load = vi.fn(async () => new Blob(['png'], { type: 'image/png' }));
    URL.createObjectURL = vi.fn(() => `blob:local-${++made}`);
    URL.revokeObjectURL = vi.fn();
    const block = { id: 'b_i', type: 'image', src: 'images/abc.png', alt: 'Logo' };
    const { rerender } = render(
      <DocImageLoader.Provider value={load}><ImageBlock block={block} editable={false} onOps={() => {}} /></DocImageLoader.Provider>,
    );
    expect(await screen.findByRole('img', { name: 'Logo' })).toHaveAttribute('src', 'blob:local-1');
    rerender(<DocImageLoader.Provider value={load}><ImageBlock block={{ ...block }} editable={false} onOps={() => {}} /></DocImageLoader.Provider>);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('img', { name: 'Logo' })).toHaveAttribute('src', 'blob:local-1');
  });
});

describe('CodeBlock as a diagram', () => {
  const diagram = (extra) => code({ language: 'mermaid', code: 'flowchart LR\n  A --> B', ...extra });
  const to = (name) => fireEvent.click(screen.getByRole('button', { name }));
  const picture = () => screen.queryByTestId('picture');
  const source = () => screen.queryByRole('textbox', { name: 'Code' });

  it('opens on the picture, with the code one switch away', () => {
    render(<CodeBlock block={diagram()} editable onOps={() => {}} />);
    expect(picture()).toHaveTextContent('flowchart LR A --> B');
    expect(source()).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Code language' })).toBeNull();
    to('Code');
    expect(picture()).toBeNull();
    expect(source()).toHaveValue('flowchart LR\n  A --> B');
    to('Diagram');
    expect(picture()).not.toBeNull();
  });

  it.each(['Mermaid', ' mermaid '])('takes the language %j', (language) => {
    render(<CodeBlock block={diagram({ language })} editable onOps={() => {}} />);
    expect(picture()).not.toBeNull();
  });

  it('opens an empty one on its code', () => {
    render(<CodeBlock block={diagram({ code: ' \n' })} editable onOps={() => {}} />);
    expect(source()).not.toBeNull();
  });

  it('gives other code no switch', () => {
    render(<CodeBlock block={code()} editable onOps={() => {}} />);
    expect(screen.queryByRole('group', { name: 'View' })).toBeNull();
  });

  it('draws the code as it was left', () => {
    const onOps = vi.fn();
    const { rerender } = render(<CodeBlock block={diagram()} editable onOps={onOps} />);
    to('Code');
    fireEvent.change(source(), { target: { value: 'flowchart TD' } });
    fireEvent.blur(source());
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_c', set: { code: 'flowchart TD' } }]);
    rerender(<CodeBlock block={diagram({ code: 'flowchart TD' })} editable onOps={onOps} />);
    to('Diagram');
    expect(picture()).toHaveTextContent('flowchart TD');
  });

  it('keeps the code in front of someone who makes it a diagram', () => {
    const { rerender } = render(<CodeBlock block={diagram({ language: '' })} editable onOps={() => {}} />);
    const box = source();
    rerender(<CodeBlock block={diagram()} editable onOps={() => {}} />);
    expect(source()).toBe(box);
    expect(screen.getByRole('button', { name: 'Diagram' })).toBeInTheDocument();
  });

  it('shows the code at once when the language changes under the picture', () => {
    const { rerender } = render(<CodeBlock block={diagram()} editable onOps={() => {}} />);
    rerender(<CodeBlock block={diagram({ language: 'js' })} editable onOps={() => {}} />);
    expect(picture()).toBeNull();
    expect(source()).not.toBeNull();
  });

  it('keeps the code when the language comes back to mermaid', () => {
    const { rerender } = render(<CodeBlock block={diagram()} editable onOps={() => {}} />);
    rerender(<CodeBlock block={diagram({ language: 'js' })} editable onOps={() => {}} />);
    rerender(<CodeBlock block={diagram()} editable onOps={() => {}} />);
    expect(picture()).toBeNull();
    expect(source()).not.toBeNull();
  });

  it('switches in a doc that cannot be edited, where the code is read-only', () => {
    render(<CodeBlock block={diagram()} editable={false} onOps={() => {}} />);
    to('Code');
    expect(source()).toHaveAttribute('readonly');
  });
});

describe('CodeBlock in a doc edited together', () => {
  const show = (block, onOps) => <TogetherContext.Provider value={/** @type {any} */ ({})}><CodeBlock block={block} editable onOps={onOps} /></TogetherContext.Provider>;
  const box = () => screen.getByRole('textbox', { name: 'Code' });

  it('says which code its edit was made from', () => {
    const onOps = vi.fn();
    const { rerender } = render(show(code(), onOps));
    box().focus();
    fireEvent.change(box(), { target: { value: 'let a = 12;' } });
    rerender(show(code({ code: '// note\nlet a = 1;' }), onOps));
    fireEvent.blur(box());
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_c', set: { code: 'let a = 12;' }, was: { code: 'let a = 1;' } }]);
  });

  it('left with nothing typed, it shows what others wrote and sends nothing', () => {
    const onOps = vi.fn();
    const { rerender } = render(show(code(), onOps));
    box().focus();
    rerender(show(code({ code: 'let b = 2;' }), onOps));
    expect(box()).toHaveValue('let a = 1;');
    fireEvent.blur(box());
    expect(box()).toHaveValue('let b = 2;');
    expect(onOps).not.toHaveBeenCalled();
  });
});
