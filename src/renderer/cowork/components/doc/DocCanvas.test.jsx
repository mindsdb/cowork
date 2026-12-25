// DocCanvas keyboard editing, end to end over a local copy of the doc: the
// keys that cross block boundaries, the Markdown shortcuts, the slash menu and
// the selection bar. The decisions themselves are tested in canvasOps.test.js.
import { useLayoutEffect, useState } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DocCanvas from './DocCanvas';
import { COMMIT_MS } from './EditableText';
import { applyLocal } from './docModel';
import { TogetherContext } from './coedit/TogetherContext';
import { asEdits } from './coedit/editorOps';
import { applyOps } from './coedit/lateOps';

const docWith = (blocks, title = 'Plan') => ({
  schema: 'cowork.doc/1', id: 'd', title, rev: 1, tabs: [{ id: 't_1', title, blocks }],
});

/** The canvas over a doc that applies its own ops, as useDoc does. */
function Live({ initial, onOps, ...props }) {
  const [doc, setDoc] = useState(initial);
  const apply = (ops, opts) => {
    onOps?.(ops);
    setDoc((d) => applyLocal(d, ops, opts) || d);
    return Promise.resolve(null);
  };
  return <DocCanvas doc={doc} tab={doc.tabs[0]} editable apply={apply} {...props} />;
}

function caretAt(el, offset) {
  const range = document.createRange();
  range.setStart(el.firstChild || el, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Select from `start` in `el` to `end` in `to` (`el` itself unless given). */
function select(el, start, end, to = el) {
  const range = document.createRange();
  range.setStart(el.firstChild, start);
  range.setEnd(to.firstChild, end);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  act(() => { document.dispatchEvent(new Event('selectionchange')); });
}

afterEach(() => { window.getSelection().removeAllRanges(); });

const blockIds = () => [...document.querySelectorAll('[data-block-id]')].map((el) => el.dataset.blockId);

describe('DocCanvas keys', () => {
  it('Enter at the end of a paragraph starts a new one below and moves there', async () => {
    const user = userEvent.setup();
    const onOps = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Hello' }])} onOps={onOps} />);
    await user.type(screen.getByRole('textbox', { name: 'Paragraph' }), '{Enter}');
    const [update, insert] = onOps.mock.calls.at(-1)[0];
    expect(update).toEqual({ op: 'update', id: 'b_1', set: { text: 'Hello' } });
    expect(insert).toMatchObject({ op: 'insert', position: { after: 'b_1' }, blocks: [{ type: 'paragraph', text: '' }] });
    expect(blockIds()).toEqual(['b_1', insert.blocks[0].id]);
    expect(document.activeElement.closest('[data-block-id]').dataset.blockId).toBe(insert.blocks[0].id);
  });

  it('Backspace at the start of a paragraph joins it to the one above', () => {
    const onOps = vi.fn();
    render(<Live initial={docWith([
      { id: 'b_1', type: 'paragraph', text: 'One' },
      { id: 'b_2', type: 'paragraph', text: 'Two' },
    ])} onOps={onOps} />);
    const two = screen.getByText('Two');
    two.focus();
    caretAt(two, 0);
    fireEvent.keyDown(two, { key: 'Backspace' });
    expect(onOps).toHaveBeenLastCalledWith([
      { op: 'update', id: 'b_1', set: { text: 'OneTwo' } },
      { op: 'delete', target: ['b_2'] },
    ]);
    expect(blockIds()).toEqual(['b_1']);
    expect(screen.getByText('OneTwo')).toBe(document.activeElement);
  });

  it('does not save the joined paragraph\'s typing again once it is gone', () => {
    vi.useFakeTimers();
    try {
      const onOps = vi.fn();
      render(<Live initial={docWith([
        { id: 'b_1', type: 'paragraph', text: 'One' },
        { id: 'b_2', type: 'paragraph', text: 'Two' },
      ])} onOps={onOps} />);
      const two = screen.getByText('Two');
      two.focus();
      two.textContent = 'Two!';
      fireEvent.input(two);
      caretAt(two, 0);
      fireEvent.keyDown(two, { key: 'Backspace' });
      act(() => { vi.advanceTimersByTime(COMMIT_MS * 2); });
      expect(onOps.mock.calls).toEqual([[[
        { op: 'update', id: 'b_1', set: { text: 'OneTwo!' } },
        { op: 'delete', target: ['b_2'] },
      ]]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Delete at the end of a paragraph pulls the next one up', () => {
    const onOps = vi.fn();
    render(<Live initial={docWith([
      { id: 'b_1', type: 'paragraph', text: 'One' },
      { id: 'b_2', type: 'paragraph', text: 'Two' },
    ])} onOps={onOps} />);
    const one = screen.getByText('One');
    one.focus();
    caretAt(one, 3);
    fireEvent.keyDown(one, { key: 'Delete' });
    expect(onOps).toHaveBeenLastCalledWith([
      { op: 'update', id: 'b_1', set: { text: 'OneTwo' } },
      { op: 'delete', target: ['b_2'] },
    ]);
  });

  it('Tab indents a list item and Shift+Tab brings it back', () => {
    const onOps = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'bullet', text: 'Item', indent: 0 }])} onOps={onOps} />);
    const item = screen.getByRole('textbox', { name: 'List item' });
    fireEvent.keyDown(item, { key: 'Tab' });
    expect(onOps).toHaveBeenLastCalledWith([{ op: 'update', id: 'b_1', set: { indent: 1, text: 'Item' } }]);
    fireEvent.keyDown(item, { key: 'Tab', shiftKey: true });
    expect(onOps).toHaveBeenLastCalledWith([{ op: 'update', id: 'b_1', set: { indent: 0, text: 'Item' } }]);
  });
});

describe('DocCanvas shortcuts', () => {
  it('turns "# " into a heading', async () => {
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: '' }])} />);
    await user.type(screen.getByRole('textbox', { name: 'Paragraph' }), '# ');
    expect(await screen.findByRole('textbox', { name: 'Heading 1' })).toBeInTheDocument();
  });

  it('turns "- " into a bullet, keeping the words after it', async () => {
    const user = userEvent.setup();
    const onOps = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: '' }])} onOps={onOps} />);
    await user.type(screen.getByRole('textbox', { name: 'Paragraph' }), '- ');
    expect(onOps).toHaveBeenLastCalledWith([{ op: 'update', id: 'b_1', set: { type: 'bullet', text: '' } }]);
    expect(await screen.findByRole('textbox', { name: 'List item' })).toBeInTheDocument();
  });

  it('turns "---" into a divider above an empty line', async () => {
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: '' }])} />);
    await user.type(screen.getByRole('textbox', { name: 'Paragraph' }), '---');
    expect(document.querySelector('.doc-divider')).not.toBeNull();
    expect(blockIds().at(-1)).toBe('b_1');
    expect(screen.getByRole('textbox', { name: 'Paragraph' }).textContent).toBe('');
  });
});

describe('DocCanvas slash menu', () => {
  it('opens on "/", filters as you type, and inserts the pick above', async () => {
    const user = userEvent.setup();
    const onOps = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: '' }])} onOps={onOps} />);
    const p = screen.getByRole('textbox', { name: 'Paragraph' });
    await user.type(p, '/');
    expect(screen.getByRole('listbox', { name: 'Insert a block' })).toBeInTheDocument();
    await user.type(p, 'tab');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Table']);
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onOps).toHaveBeenLastCalledWith([
      { op: 'insert', position: { before: 'b_1' }, blocks: [expect.objectContaining({ type: 'table' })] },
    ]);
    expect(p.textContent).toBe('');
  });

  it('moves through the list with the arrows and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: '' }])} />);
    const p = screen.getByRole('textbox', { name: 'Paragraph' });
    await user.type(p, '/');
    const options = () => screen.getAllByRole('option');
    expect(options()[0]).toHaveAttribute('aria-selected', 'true');
    // The page's editable root keeps the focus; a screen reader follows the active item.
    const page = screen.getByRole('textbox', { name: 'Plan' });
    expect(page).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
    expect(page).toHaveAttribute('aria-activedescendant', options()[0].id);
    await user.keyboard('{ArrowDown}');
    expect(options()[1]).toHaveAttribute('aria-selected', 'true');
    expect(page).toHaveAttribute('aria-activedescendant', options()[1].id);
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(options().at(-1)).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(page).not.toHaveAttribute('aria-activedescendant');
  });

  it('turns the line into the block picked', async () => {
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: '' }])} />);
    await user.type(screen.getByRole('textbox', { name: 'Paragraph' }), '/quote');
    await user.click(screen.getByRole('option', { name: /Quote/ }));
    expect(document.querySelector('.doc-quote [contenteditable="true"]')).not.toBeNull();
  });
});

describe('DocCanvas selection bar', () => {
  it('offers formatting and "Edit with agent" for selected words', async () => {
    const user = userEvent.setup();
    const onAskAgent = vi.fn();
    const onSelectionChange = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Acme is the pick' }])}
      onAskAgent={onAskAgent} onSelectionChange={onSelectionChange} />);
    const p = screen.getByText('Acme is the pick');
    select(p, 0, 4);
    const bar = await screen.findByRole('toolbar', { name: 'Format' });
    expect(onSelectionChange).toHaveBeenLastCalledWith({ blockIds: ['b_1'], quote: 'Acme' });

    await user.click(screen.getByRole('button', { name: 'Code' }));
    expect(p.querySelector('code')?.textContent).toBe('Acme');

    await user.click(screen.getByRole('button', { name: /Edit with agent/ }));
    expect(bar).not.toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Request for the agent' }), 'Say why{Enter}');
    expect(onAskAgent).toHaveBeenCalledWith({ blockIds: ['b_1'], quote: 'Acme', request: 'Say why', tabId: 't_1', mode: 'edit' });
  });

  it('closes an open request box when the agent handler goes away', async () => {
    const user = userEvent.setup();
    const initial = docWith([{ id: 'b_1', type: 'paragraph', text: 'Acme is the pick' }]);
    const { rerender } = render(<Live initial={initial} onAskAgent={vi.fn()} />);
    select(screen.getByText('Acme is the pick'), 0, 4);
    await screen.findByRole('toolbar', { name: 'Format' });
    await user.click(screen.getByRole('button', { name: /Edit with agent/ }));
    expect(screen.getByRole('textbox', { name: 'Request for the agent' })).toBeInTheDocument();

    rerender(<Live initial={initial} />);
    expect(screen.queryByRole('textbox', { name: 'Request for the agent' })).toBeNull();
  });

  it('forgets the request when the handler goes away, so nothing stale returns with it', async () => {
    const user = userEvent.setup();
    const initial = docWith([{ id: 'b_1', type: 'paragraph', text: 'Acme is the pick' }]);
    const { rerender } = render(<Live initial={initial} onAskAgent={vi.fn()} />);
    const p = screen.getByText('Acme is the pick');
    select(p, 0, 4);
    await screen.findByRole('toolbar', { name: 'Format' });
    await user.click(screen.getByRole('button', { name: /Edit with agent/ }));
    expect(document.querySelector('.doc-block--selected')).not.toBeNull();

    rerender(<Live initial={initial} />);
    expect(document.querySelector('.doc-block--selected')).toBeNull();
    select(p, 0, 4);
    expect(await screen.findByRole('toolbar', { name: 'Format' })).toBeInTheDocument();

    rerender(<Live initial={initial} onAskAgent={vi.fn()} />);
    expect(screen.queryByRole('textbox', { name: 'Request for the agent' })).toBeNull();
  });

  it('links the selected words', async () => {
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'See the brief' }])} />);
    const p = screen.getByText('See the brief');
    select(p, 4, 13);
    await user.click(await screen.findByRole('button', { name: 'Link' }));
    await user.type(screen.getByRole('textbox', { name: 'Link address' }), 'example.com/brief{Enter}');
    expect(p.querySelector('a')).toHaveAttribute('href', 'https://example.com/brief');
    expect(p.querySelector('a').textContent).toBe('the brief');
    expect(screen.queryByRole('dialog', { name: 'Add link' })).toBeNull();
  });

  it('keeps the pick while the selection is outside the page, and clears it once the caret is back in it', async () => {
    // Found in review: nothing ever cleared it, so a passage picked once rode
    // on every later message. It must survive the focus moving to the
    // chat's composer, though: asking about the passage there is its point.
    const onSelectionChange = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Acme is the pick' }])} onSelectionChange={onSelectionChange} />);
    const p = screen.getByText('Acme is the pick');
    select(p, 0, 4);
    await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith({ blockIds: ['b_1'], quote: 'Acme' }));

    const composer = document.body.appendChild(document.createElement('textarea'));
    try {
      caretAt(composer, 0);
      act(() => { document.dispatchEvent(new Event('selectionchange')); });
      await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
      expect(onSelectionChange).not.toHaveBeenCalledWith(null);

      caretAt(p, 2);
      act(() => { document.dispatchEvent(new Event('selectionchange')); });
      await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith(null));
    } finally {
      composer.remove();
    }
  });

  it('hides when the selection collapses', async () => {
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Acme' }])} onAskAgent={() => {}} />);
    select(screen.getByText('Acme'), 0, 4);
    await screen.findByRole('toolbar', { name: 'Format' });
    window.getSelection().removeAllRanges();
    act(() => { document.dispatchEvent(new Event('selectionchange')); });
    await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
  });
});

describe('DocCanvas comment mode', () => {
  const table = {
    id: 'b_t', type: 'table', v: 1,
    columns: [{ id: 'c_task', name: 'Task', kind: 'text' }],
    rows: [{ id: 'r_1', cells: { c_task: 'Post roles' } }],
  };
  const commentBox = () => document.querySelector('.doc-ask input');

  it('comments on the whole block a click lands on, a table included', async () => {
    const user = userEvent.setup();
    const onComment = vi.fn().mockResolvedValue(true);
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Intro' }, table])}
      editable={false} commenting onComment={onComment} />);
    await user.click(screen.getByText('Post roles'));
    expect(document.querySelector('[data-block-id="b_t"]')).toHaveClass('doc-block--selected');
    expect(document.querySelector('.doc-ask__quote')).toBeNull();

    await user.type(commentBox(), 'Add owners{Enter}');
    expect(onComment).toHaveBeenCalledWith({ tab: 't_1', blockIds: ['b_t'], quote: '', text: 'Add owners' });
    await waitFor(() => expect(commentBox()).toBeNull());
  });

  it('comments on the words selected when the click ends a selection', async () => {
    const user = userEvent.setup();
    const onComment = vi.fn().mockResolvedValue(true);
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Acme is the pick' }])}
      editable={false} commenting onComment={onComment} onAskAgent={vi.fn()} />);
    const p = screen.getByText('Acme is the pick');
    select(p, 0, 4);
    fireEvent.click(p);
    expect(document.querySelector('.doc-ask__quote')).toHaveTextContent('Acme');
    // No formatting bar and no "Edit with agent" over the words in comment mode.
    expect(screen.queryByRole('toolbar', { name: 'Format' })).toBeNull();

    await user.type(commentBox(), 'Which Acme?{Enter}');
    expect(onComment).toHaveBeenCalledWith({ tab: 't_1', blockIds: ['b_1'], quote: 'Acme', text: 'Which Acme?' });
  });

  it('moves the comment box to the next block clicked', async () => {
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'One' }, { id: 'b_2', type: 'paragraph', text: 'Two' }])}
      editable={false} commenting onComment={vi.fn()} />);
    await user.click(screen.getByText('One'));
    await user.click(screen.getByText('Two'));
    // The first box, left empty, closes itself a moment later and must not take the second with it.
    await new Promise((r) => setTimeout(r, 200));
    expect(commentBox()).not.toBeNull();
    expect(document.querySelector('[data-block-id="b_2"]')).toHaveClass('doc-block--selected');
    expect(document.querySelector('[data-block-id="b_1"]')).not.toHaveClass('doc-block--selected');
  });

  it('does not follow a link in the page', () => {
    const onComment = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'See [the brief](https://example.com)' }])}
      editable={false} commenting onComment={onComment} />);
    const link = screen.getByRole('link', { name: 'the brief' });
    const clicked = fireEvent.click(link);
    expect(clicked).toBe(false); // default prevented
    expect(commentBox()).not.toBeNull();
  });

  it('leaves a click alone outside comment mode', async () => {
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Intro' }])} onComment={vi.fn()} />);
    await user.click(screen.getByRole('textbox', { name: 'Paragraph' }));
    expect(commentBox()).toBeNull();
  });

  it('keeps a diagram on its code and a chart on its data when comment mode starts and ends', async () => {
    const user = userEvent.setup();
    const initial = docWith([
      { id: 'b_1', type: 'code', language: 'mermaid', code: 'flowchart LR\n  A --> B' },
      { id: 'b_2', type: 'chart', chart: 'bar', title: 'Sales', x: ['Q1', 'Q2'], series: [{ name: 'Value', values: [1, 2] }] },
    ]);
    const { rerender } = render(<Live initial={initial} onComment={vi.fn()} />);
    const pressed = (name) => expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Code' }));
    await user.click(screen.getByRole('button', { name: 'Data' }));
    const code = screen.getByRole('textbox', { name: 'Code' });
    rerender(<Live initial={initial} onComment={vi.fn()} editable={false} commenting />);
    pressed('Code');
    pressed('Data');
    expect(code).toHaveAttribute('readonly');
    rerender(<Live initial={initial} onComment={vi.fn()} />);
    pressed('Code');
    pressed('Data');
    expect(screen.getByRole('textbox', { name: 'Code' })).toBe(code);
  });

  it('saves typed text when comment mode starts', async () => {
    const user = userEvent.setup();
    const onOps = vi.fn();
    const initial = docWith([{ id: 'b_1', type: 'paragraph', text: 'Intro' }]);
    const { rerender } = render(<Live initial={initial} onOps={onOps} onComment={vi.fn()} />);
    const p = screen.getByRole('textbox', { name: 'Paragraph' });
    await user.click(p);
    caretAt(p, 5);
    await user.keyboard('!!');
    rerender(<Live initial={initial} onOps={onOps} onComment={vi.fn()} editable={false} commenting />);
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_1', set: { text: 'Intro!!' } }]);
    expect(screen.queryByRole('textbox', { name: 'Paragraph' })).toBeNull();
  });
});

describe('DocCanvas leaving the page', () => {
  it('leaves no timer behind when it unmounts just after a block loses the caret', () => {
    vi.useFakeTimers();
    try {
      const { unmount } = render(<Live initial={docWith([
        { id: 'b_1', type: 'paragraph', text: 'One' },
        { id: 'b_2', type: 'paragraph', text: 'Two' },
      ])} />);
      for (const text of ['One', 'Two']) {
        const el = screen.getByText(text);
        el.focus();
        caretAt(el, 0);
        act(() => { document.dispatchEvent(new Event('selectionchange')); });
      }
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DocCanvas title', () => {
  it('puts the title back when it is emptied', () => {
    const onOps = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Lead' }])} onOps={onOps} />);
    const title = screen.getByRole('textbox', { name: 'Title' });
    title.focus();
    title.textContent = '  ';
    fireEvent.input(title);
    fireEvent.blur(title);
    expect(title.textContent).toBe('Plan');
    expect(onOps).not.toHaveBeenCalled();
  });

  it('renames the doc', () => {
    const onOps = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Lead' }])} onOps={onOps} />);
    const title = screen.getByRole('textbox', { name: 'Title' });
    title.focus();
    title.textContent = 'Plan B ';
    fireEvent.input(title);
    fireEvent.blur(title);
    expect(onOps).toHaveBeenCalledWith([{ op: 'rename_doc', title: 'Plan B' }]);
  });
});

describe('DocCanvas adding a tab', () => {
  const lead = [{ id: 'b_1', type: 'paragraph', text: 'Lead' }];

  it('offers Add tab under the title of a doc of one tab, to an editor', async () => {
    const onAddTab = vi.fn();
    const { unmount } = render(<Live initial={docWith(lead)} onAddTab={onAddTab} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add tab' }));
    expect(onAddTab).toHaveBeenCalledTimes(1);
    unmount();
    const doc = docWith(lead);
    render(<DocCanvas doc={doc} tab={doc.tabs[0]} editable={false} apply={vi.fn()} onAddTab={onAddTab} />);
    expect(screen.queryByRole('button', { name: 'Add tab' })).toBeNull();
  });

  it('leaves adding to the tab rail once a doc has tabs', () => {
    const doc = { ...docWith(lead), tabs: [{ id: 't_1', title: 'Plan', blocks: lead }, { id: 't_2', title: 'Risks', blocks: [] }] };
    render(<DocCanvas doc={doc} tab={doc.tabs[0]} editable apply={vi.fn()} onAddTab={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Add tab' })).toBeNull();
  });

  it('opens a tab just added with its title selected, to be named, once', () => {
    const doc = { ...docWith(lead), tabs: [{ id: 't_1', title: 'Plan', blocks: lead }, { id: 't_2', title: 'Untitled', blocks: [] }] };
    const onNamed = vi.fn();
    render(<DocCanvas doc={doc} tab={doc.tabs[1]} editable apply={vi.fn()} nameTitle onNamed={onNamed} />);
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveFocus();
    expect(window.getSelection().toString()).toBe('Untitled');
    expect(onNamed).toHaveBeenCalledTimes(1);
  });

  it('says how to start in a tab with nothing in it, and starts there on a click', () => {
    // Found in the packaged app: a tab added from the rail showed a blank page.
    const onOps = vi.fn();
    render(<Live initial={docWith([])} onOps={onOps} />);
    fireEvent.mouseDown(screen.getByText('Start writing, or type / for blocks'));
    expect(onOps.mock.calls[0][0]).toMatchObject([{ op: 'insert', position: 'end', blocks: [{ type: 'paragraph', text: '' }] }]);
    expect(screen.queryByText('Start writing, or type / for blocks', { selector: '.doc-empty-hint' })).toBeNull();
  });
});

describe('DocCanvas block handles', () => {
  it('name the block they act on', () => {
    render(<Live initial={docWith([
      { id: 'b_1', type: 'heading', level: 2, text: 'Risks' },
      { id: 'b_2', type: 'paragraph', text: '' },
    ])} />);
    expect(screen.getByRole('button', { name: 'Options for Heading 2 “Risks”' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a block below Empty paragraph' })).toBeInTheDocument();
  });
});



describe('DocCanvas, from the QA round of 2026-10-26', () => {
  it('closes a "+" menu whose line was deleted', async () => {
    // Found in QA: "+", then Backspace on the new line, left the menu open over the
    // page, taking clicks, until something scrolled.
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Text' }, { id: 'b_2', type: 'paragraph', text: 'More' }])} />);
    await user.click(screen.getAllByRole('button', { name: /^Add a block below/ })[0]);
    expect(screen.getByRole('listbox', { name: 'Insert a block' })).toBeInTheDocument();
    await user.keyboard('{Backspace}');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('keeps filtering the "+" menu as a word is typed', async () => {
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Text' }])} />);
    await user.click(screen.getByRole('button', { name: /^Add a block below/ }));
    await user.keyboard('chart');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Chart']);
  });

  it('puts the caret in the code block "```" makes', async () => {
    const user = userEvent.setup();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: '' }])} />);
    await user.type(screen.getByRole('textbox', { name: 'Paragraph' }), '```');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Code' })));
  });

  it('keeps a pasted image beside the doc and puts it after the line', async () => {
    const onOps = vi.fn();
    const onUploadImage = vi.fn(async () => 'images/abc.png');
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Logo below' }])} onOps={onOps} onUploadImage={onUploadImage} />);
    const p = screen.getByRole('textbox', { name: 'Paragraph' });
    const file = new File(['png'], 'team logo.png', { type: 'image/png' });
    await act(async () => { fireEvent.paste(p, { clipboardData: { files: [file], getData: () => '' } }); });
    expect(onUploadImage).toHaveBeenCalledWith(file);
    expect(onOps).toHaveBeenLastCalledWith([{ op: 'insert', position: { after: 'b_1' },
      blocks: [expect.objectContaining({ type: 'image', src: 'images/abc.png', alt: 'team logo' })] }]);
  });

  it('offers Image in the "/" menu only where an image can be kept', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: '' }])} />);
    await user.type(screen.getByRole('textbox', { name: 'Paragraph' }), '/ima');
    expect(screen.queryByRole('option', { name: /Image/ })).toBeNull();
    unmount();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: '' }])} onUploadImage={vi.fn()} />);
    await user.type(screen.getByRole('textbox', { name: 'Paragraph' }), '/ima');
    expect(screen.getByRole('option', { name: /Image/ })).toBeInTheDocument();
  });
});

describe('DocCanvas selection across blocks', () => {
  const three = () => docWith([
    { id: 'b_1', type: 'paragraph', text: 'Hello world' },
    { id: 'b_2', type: 'heading', level: 2, text: 'Middle' },
    { id: 'b_3', type: 'paragraph', text: 'Last line' },
  ]);
  const root = () => document.querySelector('.doc-blocks');

  /** An edit the browser announces before making it, as it does for every key over a selection. */
  const announce = (inputType, data) => {
    const e = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
    act(() => { root().dispatchEvent(e); });
    return e;
  };

  it('puts the blocks in one editable root: text fields are its leaves, the rest are not editable', () => {
    render(<Live initial={docWith([
      { id: 'b_1', type: 'task', text: 'Ship it' },
      { id: 'c_1', type: 'code', lang: 'js', code: 'x()' },
    ])} />);
    expect(root().getAttribute('contenteditable')).toBe('true');
    expect(screen.getByText('Ship it').dataset.docLeaf).toBe('text');
    expect(screen.getByRole('checkbox').getAttribute('contenteditable')).toBe('false');
    expect(document.querySelector('[data-block-id="c_1"] .doc-island').getAttribute('contenteditable')).toBe('false');
    expect(document.querySelector('[data-block-id="b_1"] .doc-gutter').getAttribute('contenteditable')).toBe('false');
  });

  it('has no editable root when the page is read-only', () => {
    render(<DocCanvas doc={three()} tab={three().tabs[0]} editable={false} apply={vi.fn()} />);
    expect(root().hasAttribute('contenteditable')).toBe(false);
    expect(root().hasAttribute('role')).toBe(false);
  });

  it('a click on a list mark puts the caret at the start of that item, not of the page', () => {
    render(<Live initial={docWith([
      { id: 'b_1', type: 'paragraph', text: 'Intro' },
      { id: 'b_2', type: 'numbered', text: 'Second item' },
    ])} />);
    const mark = document.querySelector('[data-block-id="b_2"] .doc-li__mark');
    expect(fireEvent.mouseDown(mark, { button: 0 })).toBe(false);
    const sel = window.getSelection();
    const at = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
    expect(at).toBe(screen.getByText('Second item'));
    expect(sel.anchorOffset).toBe(0);
  });

  it('Backspace over a selection from one block into another takes the selection out and joins the two', () => {
    const onOps = vi.fn();
    render(<Live initial={three()} onOps={onOps} />);
    select(screen.getByText('Hello world'), 5, 4, screen.getByText('Last line'));
    expect(announce('deleteContentBackward').defaultPrevented).toBe(true);
    expect(onOps).toHaveBeenLastCalledWith([
      { op: 'update', id: 'b_1', set: { text: 'Hello line' } },
      { op: 'delete', target: ['b_2', 'b_3'] },
    ]);
    expect(blockIds()).toEqual(['b_1']);
    expect(screen.getByText('Hello line')).toBeInTheDocument();
  });

  it('typing over a selection across blocks replaces it with what was typed', () => {
    const onOps = vi.fn();
    render(<Live initial={three()} onOps={onOps} />);
    select(screen.getByText('Hello world'), 6, 3, screen.getByText('Middle'));
    expect(announce('insertText', 'there, ').defaultPrevented).toBe(true);
    expect(onOps).toHaveBeenLastCalledWith([
      { op: 'update', id: 'b_1', set: { text: 'Hello there, dle' } },
      { op: 'delete', target: ['b_2'] },
    ]);
  });

  it('Enter over a selection across blocks keeps the last block, with what followed', () => {
    const onOps = vi.fn();
    render(<Live initial={three()} onOps={onOps} />);
    select(screen.getByText('Hello world'), 5, 4, screen.getByText('Last line'));
    announce('insertParagraph');
    expect(onOps).toHaveBeenLastCalledWith([
      { op: 'update', id: 'b_1', set: { text: 'Hello' } },
      { op: 'update', id: 'b_3', set: { text: ' line' } },
      { op: 'delete', target: ['b_2'] },
    ]);
    expect(blockIds()).toEqual(['b_1', 'b_3']);
  });

  it('pasting lines over a selection across blocks puts them between what is left', () => {
    const onOps = vi.fn();
    render(<Live initial={three()} onOps={onOps} />);
    select(screen.getByText('Hello world'), 5, 4, screen.getByText('Last line'));
    fireEvent.paste(root(), { clipboardData: { files: [], getData: () => '- one\n- two' } });
    const ops = onOps.mock.calls.at(-1)[0];
    expect(ops.slice(0, 3)).toEqual([
      { op: 'update', id: 'b_1', set: { text: 'Hello' } },
      { op: 'update', id: 'b_3', set: { text: ' line' } },
      { op: 'delete', target: ['b_2'] },
    ]);
    expect(ops[3]).toEqual({ op: 'insert', position: { after: 'b_1' }, markdown: '- one\n- two' });
  });

  it('an image pasted over a selection across blocks takes its place', async () => {
    const onOps = vi.fn();
    const onUploadImage = vi.fn(async () => 'images/shot.png');
    render(<Live initial={three()} onOps={onOps} onUploadImage={onUploadImage} />);
    select(screen.getByText('Hello world'), 5, 4, screen.getByText('Last line'));
    const file = new File(['png'], 'shot.png', { type: 'image/png' });
    await act(async () => { fireEvent.paste(root(), { clipboardData: { files: [file], getData: () => '' } }); });
    expect(onUploadImage).toHaveBeenCalledWith(file);
    expect(onOps.mock.calls.at(-1)[0]).toEqual([{ op: 'insert', position: { after: 'b_1' },
      blocks: [expect.objectContaining({ type: 'image', src: 'images/shot.png' })] }]);
  });

  it('a paste over a selection across blocks with nothing this page can take changes nothing', () => {
    const onOps = vi.fn();
    render(<Live initial={three()} onOps={onOps} />);
    select(screen.getByText('Hello world'), 5, 4, screen.getByText('Last line'));
    const file = new File(['png'], 'shot.png', { type: 'image/png' });
    fireEvent.paste(root(), { clipboardData: { files: [file], getData: () => '' } });
    expect(onOps).not.toHaveBeenCalled();
  });

  it('a formatting shortcut over a selection across blocks changes nothing', () => {
    const onOps = vi.fn();
    render(<Live initial={three()} onOps={onOps} />);
    select(screen.getByText('Hello world'), 5, 4, screen.getByText('Last line'));
    const bold = fireEvent.keyDown(root(), { key: 'b', metaKey: true });
    expect(bold).toBe(false);
    expect(onOps).not.toHaveBeenCalled();
  });

  it('a delete at the edge of a block is not left to the browser, which would join the markup', () => {
    render(<Live initial={three()} />);
    const last = screen.getByText('Last line');
    caretAt(last, 0);
    const del = new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true });
    const middle = screen.getByText('Middle').firstChild;
    const target = document.createRange();
    target.setStart(middle, 6);
    target.setEnd(last.firstChild, 0);
    del.getTargetRanges = () => [target];
    act(() => { last.dispatchEvent(del); });
    expect(del.defaultPrevented).toBe(true);
  });

  it('Select all takes the block it is in first', () => {
    render(<Live initial={three()} />);
    const middle = screen.getByText('Middle');
    caretAt(middle, 2);
    fireEvent.keyDown(middle, { key: 'a', metaKey: true });
    expect(window.getSelection().toString()).toBe('Middle');
  });

  it('commits what was typed in a block when the selection runs out of it', () => {
    vi.useFakeTimers();
    try {
      const onOps = vi.fn();
      render(<Live initial={three()} onOps={onOps} />);
      const first = screen.getByText('Hello world');
      first.focus();
      first.textContent = 'Hello world!';
      fireEvent.input(first);
      select(first, 2, 2, screen.getByText('Middle'));
      expect(onOps).toHaveBeenLastCalledWith([{ op: 'update', id: 'b_1', set: { text: 'Hello world!' } }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DocCanvas blocks the agent is editing', () => {
  const three = () => docWith([
    { id: 'b_1', type: 'paragraph', text: 'Hello world' },
    { id: 'b_2', type: 'heading', level: 2, text: 'Middle' },
    { id: 'b_3', type: 'paragraph', text: 'Last line' },
  ]);
  const root = () => document.querySelector('.doc-blocks');
  const block = (id) => document.querySelector(`[data-block-id="${id}"]`);
  const announce = (inputType, data) => {
    const e = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
    act(() => { root().dispatchEvent(e); });
    return e;
  };

  it('shows a locked block read-only, with a spinner where its handles were', () => {
    render(<Live initial={three()} locked={new Set(['b_2'])} />);
    expect(screen.getByText('Middle').getAttribute('contenteditable')).toBe('false');
    expect(block('b_2')).toHaveClass('doc-block--locked');
    expect(block('b_2')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status', { name: 'The agent is editing this block' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Options for Heading 2/ })).not.toBeInTheDocument();
    // The blocks around it are as editable as ever.
    expect(screen.getByText('Hello world').getAttribute('contenteditable')).toBe('true');
    expect(screen.getByRole('button', { name: /Options for Paragraph “Hello world”/ })).toBeInTheDocument();
  });

  it('takes edits again once unlocked', () => {
    const initial = three();
    const { rerender } = render(<Live initial={initial} locked={new Set(['b_2'])} />);
    rerender(<Live initial={initial} locked={new Set()} />);
    expect(screen.getByText('Middle').getAttribute('contenteditable')).toBe('true');
    expect(block('b_2')).not.toHaveClass('doc-block--locked');
    expect(screen.queryByRole('status', { name: 'The agent is editing this block' })).not.toBeInTheDocument();
  });

  it('a locked block that is not text is read-only too', () => {
    render(<Live initial={docWith([{ id: 'c_1', type: 'code', language: 'js', code: 'x()' }])} locked={new Set(['c_1'])} />);
    expect(block('c_1').querySelector('textarea')).toHaveAttribute('readonly');
  });

  it('Backspace and Delete beside a locked block do not join it', () => {
    const onOps = vi.fn();
    render(<Live initial={three()} onOps={onOps} locked={new Set(['b_2'])} />);
    const last = screen.getByText('Last line');
    last.focus();
    caretAt(last, 0);
    fireEvent.keyDown(last, { key: 'Backspace' });
    const first = screen.getByText('Hello world');
    first.focus();
    caretAt(first, 11);
    fireEvent.keyDown(first, { key: 'Delete' });
    expect(onOps).not.toHaveBeenCalled();
    expect(blockIds()).toEqual(['b_1', 'b_2', 'b_3']);
    expect(screen.getByText('Hello world')).toBeInTheDocument();
    expect(screen.getByText('Last line')).toBeInTheDocument();
  });

  it('typing, deleting, cutting, Enter or pasting over a selection that reaches a locked block changes nothing', () => {
    const onOps = vi.fn();
    render(<Live initial={three()} onOps={onOps} locked={new Set(['b_2'])} />);
    const intoLocked = () => select(screen.getByText('Hello world'), 5, 3, screen.getByText('Middle'));
    for (const [type, data] of [['insertText', 'x'], ['deleteContentBackward'], ['deleteByCut'], ['insertParagraph']]) {
      intoLocked();
      expect(announce(type, data).defaultPrevented).toBe(true);
      // Collapsed to its start, so an input method composes nowhere near the locked block.
      expect(window.getSelection().isCollapsed).toBe(true);
    }
    intoLocked();
    fireEvent.paste(root(), { clipboardData: { files: [], getData: () => 'pasted' } });
    // A selection over the locked block whole, from the block above to the one below.
    select(screen.getByText('Hello world'), 5, 4, screen.getByText('Last line'));
    expect(announce('deleteContentBackward').defaultPrevented).toBe(true);
    expect(onOps).not.toHaveBeenCalled();
    expect(blockIds()).toEqual(['b_1', 'b_2', 'b_3']);
    expect(screen.getByText('Middle')).toBeInTheDocument();
  });

  it('a refused selection that starts in a locked block collapses to its end outside it', () => {
    render(<Live initial={three()} locked={new Set(['b_2'])} />);
    select(screen.getByText('Middle'), 2, 4, screen.getByText('Last line'));
    // An input method starts composing over it: the selection must leave the locked block first.
    act(() => { root().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
    const sel = window.getSelection();
    expect(sel.isCollapsed).toBe(true);
    expect(sel.anchorNode.parentElement.closest('[data-block-id]').dataset.blockId).toBe('b_3');
  });

  it('a selection across blocks that are not locked still edits', () => {
    const onOps = vi.fn();
    render(<Live initial={three()} onOps={onOps} locked={new Set(['b_3'])} />);
    select(screen.getByText('Hello world'), 6, 3, screen.getByText('Middle'));
    announce('insertText', 'there, ');
    expect(onOps).toHaveBeenLastCalledWith([
      { op: 'update', id: 'b_1', set: { text: 'Hello there, dle' } },
      { op: 'delete', target: ['b_2'] },
    ]);
  });

  it('arrows hop over a locked block', () => {
    render(<Live initial={three()} locked={new Set(['b_2'])} />);
    const first = screen.getByText('Hello world');
    first.focus();
    caretAt(first, 11);
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const sel = window.getSelection();
    const at = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
    expect(at.closest('[data-block-id]').dataset.blockId).toBe('b_3');
  });

  it('offers no formatting over a selection in a locked block', async () => {
    render(<Live initial={three()} onAskAgent={vi.fn()} locked={new Set(['b_2'])} />);
    select(screen.getByText('Middle'), 0, 3);
    await screen.findByRole('toolbar', { name: 'Format' });
    expect(screen.queryByRole('button', { name: 'Bold' })).not.toBeInTheDocument();
  });

  it('saves what was typed in the blocks asked about before asking, so the lock does not drop it', async () => {
    const user = userEvent.setup();
    const onOps = vi.fn();
    const onAskAgent = vi.fn();
    render(<Live initial={docWith([{ id: 'b_1', type: 'paragraph', text: 'Acme is the pick' }])}
      onOps={onOps} onAskAgent={onAskAgent} />);
    const p = screen.getByText('Acme is the pick');
    p.focus();
    p.textContent = 'Acme is the pick!';
    fireEvent.input(p);
    select(p, 0, 4);
    await user.click(await screen.findByRole('button', { name: /Edit with agent/ }));
    await user.type(screen.getByRole('textbox', { name: 'Request for the agent' }), 'Say why{Enter}');
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_1', set: { text: 'Acme is the pick!' } }]);
    expect(onOps.mock.invocationCallOrder[0]).toBeLessThan(onAskAgent.mock.invocationCallOrder[0]);
  });
});

describe('DocCanvas in a doc edited together', () => {
  /** The canvas over a doc edited as a session does; `others(ops)` is someone else's edit. */
  function setup(blocks) {
    const sent = [];
    const fields = new Set();
    const shared = {
      add: (f) => { fields.add(f); return () => fields.delete(f); },
      composing: () => false, setComposing: vi.fn(), together: () => false, waiting: () => false,
    };
    let set;
    let now = docWith(blocks);
    const put = (next) => { now = next; set(next); };
    function Shared() {
      const [doc, setDoc] = useState(now);
      useLayoutEffect(() => { set = setDoc; }, []);
      const apply = (ops, opts) => {
        const edits = asEdits(now, ops, opts);
        if (edits.length) sent.push(edits);
        put(applyOps(now, edits, opts));
        return Promise.resolve(null);
      };
      return <TogetherContext.Provider value={shared}><DocCanvas doc={doc} tab={doc.tabs[0]} editable apply={apply} /></TogetherContext.Provider>;
    }
    render(<Shared />);
    const others = (ops, steps) => act(() => {
      fields.forEach((f) => f.commit?.());
      const before = now;
      const after = applyOps(now, ops, { tab: 't_1' });
      fields.forEach((f) => f.moved?.({ before, after, steps: { t_1: steps || [] } }));
      put(after);
    });
    return { sent, others, shared, texts: () => now.tabs[0].blocks.map((b) => b.text) };
  }
  const p = (id, text, more) => ({ id, type: 'paragraph', text, ...more });
  const leaf = (id) => document.querySelector(`[data-block-id="${id}"] [data-doc-leaf="text"]`);
  const type = (el, text) => { el.focus(); el.textContent = text; caretAt(el, text.length); fireEvent.input(el); };

  it('Enter right after typing sends the words, then the split', () => {
    const { sent, texts } = setup([p('b_1', 'one')]);
    type(leaf('b_1'), 'one two');
    caretAt(leaf('b_1'), 4);
    fireEvent.keyDown(leaf('b_1'), { key: 'Enter' });
    expect(sent.map((ops) => ops.map((op) => op.op))).toEqual([['text'], ['split']]);
    expect(sent[1][0]).toMatchObject({ id: 'b_1', at: 4, block: { type: 'paragraph' } });
    expect(texts()).toEqual(['one ', 'two']);
  });

  it('Backspace joins two blocks in one step, and keeps what was just typed', () => {
    const { sent, texts } = setup([p('b_1', 'one '), p('b_2', 'two')]);
    type(leaf('b_2'), 'two!');
    caretAt(leaf('b_2'), 0);
    fireEvent.keyDown(leaf('b_2'), { key: 'Backspace' });
    expect(sent.at(-1)).toEqual([{ op: 'merge', from: 'b_2', to: 'b_1', at: 4, len: 4 }]);
    expect(texts()).toEqual(['one two!']);
  });

  it('a Markdown shortcut turns the block and keeps what others typed in it', () => {
    const { others, texts } = setup([p('b_1', 'plan')]);
    others([{ op: 'text', id: 'b_1', field: 'text', edit: [4, ' B'] }]);
    const el = leaf('b_1');
    el.focus();
    el.textContent = '# plan B';
    caretAt(el, 2);
    fireEvent.input(el);
    expect(texts()).toEqual(['plan B']);
    expect(document.querySelector('.doc-h--1').textContent).toBe('plan B');
  });

  it('words typed as others write in the same block both stay', () => {
    const { others, texts } = setup([p('b_1', 'one')]);
    type(leaf('b_1'), 'one two');
    others([{ op: 'text', id: 'b_1', field: 'text', edit: ['so '] }]);
    expect(texts()).toEqual(['so one two']);
    expect(leaf('b_1').textContent).toBe('so one two');
    expect(window.getSelection().anchorOffset).toBe(10);
  });

  it('the caret goes along when others split or join its block', () => {
    const { others } = setup([p('b_0', 'zero '), p('b_1', 'one two')]);
    leaf('b_1').closest('.doc-blocks').focus();
    caretAt(leaf('b_1'), 6);
    const block = { id: 'b_2', type: 'paragraph' };
    others([{ op: 'split', id: 'b_1', at: 4, block }], [{ split: 'b_1', at: 4, block }]);
    expect([leaf('b_2').contains(window.getSelection().anchorNode), window.getSelection().anchorOffset]).toEqual([true, 2]);
    leaf('b_1').closest('.doc-blocks').focus();
    caretAt(leaf('b_1'), 1);
    act(() => { document.dispatchEvent(new Event('selectionchange')); });
    others([{ op: 'merge', from: 'b_1', to: 'b_0', at: 5, len: 4 }], [{ merge: 'b_1', to: 'b_0', at: 5, len: 4, tail: 0 }]);
    expect([leaf('b_0').contains(window.getSelection().anchorNode), window.getSelection().anchorOffset]).toEqual([true, 6]);
  });

  it('says when an input method composes', () => {
    const { shared } = setup([p('b_1', 'one')]);
    leaf('b_1').focus();
    caretAt(leaf('b_1'), 1);
    fireEvent.compositionStart(leaf('b_1'));
    fireEvent.compositionEnd(leaf('b_1'));
    expect(shared.setComposing.mock.calls).toEqual([[leaf('b_1')], [null]]);
  });
});
