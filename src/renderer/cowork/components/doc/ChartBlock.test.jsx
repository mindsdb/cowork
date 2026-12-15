// ChartBlock draws every kind from its table or its own data, says what is
// missing, and changes through ops.
import { useRef, useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ChartBlock from './ChartBlock';
import { applyLocal, settleOps } from './docModel';

const table = {
  id: 'b_t', type: 'table',
  columns: [{ id: 'c_v', name: 'Vendor', kind: 'text' }, { id: 'c_p', name: 'Price', kind: 'number' }, { id: 'c_q', name: 'Quote', kind: 'number' }],
  rows: [{ id: 'r_1', cells: { c_v: 'Acme', c_p: '12,000', c_q: '11,000' } }, { id: 'r_2', cells: { c_v: 'Beta', c_p: '-1,500', c_q: '' } }],
};
const fromTable = (chart, extra) => ({ id: 'b_c', type: 'chart', chart, title: 'Cost', unit: '$', source: { table: 'b_t', x: 'Vendor', y: ['Price', 'Quote'] }, ...extra });
const tab = (...blocks) => ({ id: 't_1', title: 'T', blocks: [table, ...blocks] });

describe('ChartBlock', () => {
  it.each(['bar', 'hbar', 'stacked', 'line', 'area'])('draws a %s chart from its table, with a legend', (kind) => {
    const block = fromTable(kind);
    render(<ChartBlock block={block} tab={tab(block)} editable onOps={() => {}} />);
    expect(screen.getByRole('img', { name: 'Cost' })).toBeInTheDocument();
    expect(screen.getByText('Updates with its table')).toBeInTheDocument();
    expect(document.querySelector('.doc-chart__legend').textContent).toBe('PriceQuote');
    expect(screen.getAllByText('Acme').length).toBeGreaterThan(0);
  });

  it('shows the values under the pointer', () => {
    const block = fromTable('bar', { unit: 'hours' });
    render(<ChartBlock block={block} tab={tab(block)} editable onOps={() => {}} />);
    const svg = screen.getByRole('img', { name: 'Cost' });
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 220 });
    fireEvent.mouseMove(svg, { clientX: 100 });
    expect(document.querySelector('.doc-tooltip').textContent).toContain('12K hours');
    expect(screen.getByText('In hours · Updates with its table')).toBeInTheDocument();
    fireEvent.mouseLeave(svg);
    expect(document.querySelector('.doc-tooltip')).toBeNull();
  });

  it('draws a donut from its own data with each share', () => {
    const block = { id: 'b_c', type: 'chart', chart: 'donut', title: 'Mix', x: ['A', 'B'], series: [{ name: 'Share', values: [3, 1] }] };
    render(<ChartBlock block={block} tab={tab(block)} editable={false} onOps={() => {}} />);
    expect(screen.getByText('Total')).toBeInTheDocument();
    expect(screen.getByText('3 · 75%')).toBeInTheDocument();
    fireEvent.mouseEnter(screen.getByText('B').closest('.doc-tooltip__row'));
    expect(screen.getAllByText('B')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Donut' })).toBeNull();
  });

  it('switches its kind', async () => {
    const user = userEvent.setup();
    const onOps = vi.fn();
    const block = fromTable('bar');
    render(<ChartBlock block={block} tab={tab(block)} editable onOps={onOps} />);
    expect(screen.getByRole('button', { name: 'Columns' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Line' }));
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_c', set: { chart: 'line' } }]);
  });

  it('says its table is gone, and offers another', async () => {
    const user = userEvent.setup();
    const onOps = vi.fn();
    const block = fromTable('bar', { source: { table: 'b_gone', x: 'Region', y: ['Price'] } });
    render(<ChartBlock block={block} tab={tab(block)} editable onOps={onOps} />);
    expect(screen.getByText('This chart’s table isn’t in this tab any more.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Use a table/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Table 1: Vendor, Price, Quote' }));
    expect(onOps).toHaveBeenCalledWith([{ op: 'update', id: 'b_c', set: { source: { table: 'b_t', x: 'Vendor', y: ['Price', 'Quote'] } } }]);
  });

  it('says which column is missing, or that there is nothing to draw', () => {
    const noX = fromTable('bar', { source: { table: 'b_t', x: 'Region', y: ['Price'] } });
    const { unmount } = render(<ChartBlock block={noX} tab={tab(noX)} editable={false} onOps={() => {}} />);
    expect(screen.getByText('Its table has no “Region” column.')).toBeInTheDocument();
    unmount();
    const empty = { id: 'b_c', type: 'chart', chart: 'bar', title: 'Empty', x: [], series: [] };
    render(<ChartBlock block={empty} tab={tab(empty)} editable={false} onOps={() => {}} />);
    expect(screen.getByText('No numbers to draw yet.')).toBeInTheDocument();
  });

  describe('the Data view', () => {
    const own = { id: 'b_c', type: 'chart', chart: 'bar', title: 'Q', x: ['Q1', 'Q2'], series: [{ name: 'Value', values: [12, null] }] };
    /** The chart in a doc that applies its edits, as useDoc does. */
    function Live({ start, onOps, ...rest }) {
      const [doc, setDoc] = useState({ tabs: [start] });
      const now = useRef(doc);
      const run = (asked) => {
        const ops = settleOps(now.current, asked, { tab: start.id });
        onOps(ops);
        now.current = applyLocal(now.current, ops, { tab: start.id });
        setDoc(now.current);
      };
      return <ChartBlock block={doc.tabs[0].blocks.find((b) => b.type === 'chart')} tab={doc.tabs[0]} editable onOps={run} {...rest} />;
    }
    const open = async (start, props) => {
      const user = userEvent.setup();
      const onOps = vi.fn();
      render(<Live start={start} onOps={onOps} {...props} />);
      await user.click(screen.getByRole('button', { name: 'Data' }));
      return { user, onOps };
    };
    const type = async (user, cell, text) => {
      await user.clear(screen.getByRole('textbox', { name: cell }));
      await user.type(screen.getByRole('textbox', { name: cell }), text);
    };
    const last = (onOps) => onOps.mock.lastCall[0];

    it('edits the chart\'s own numbers, and the chart draws them', async () => {
      const { user, onOps } = await open(tab(own));
      expect(screen.queryByRole('img')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Donut' })).toBeNull();
      await type(user, 'Value, row 2', '1,500');
      await user.click(screen.getByRole('button', { name: 'Chart' }));
      expect(last(onOps)).toEqual([{ op: 'update', id: 'b_c', set: { x: ['Q1', 'Q2'], series: [{ name: 'Value', values: [12, 1500] }] } }]);
      expect(screen.getByRole('img', { name: 'Q' })).toBeInTheDocument();
      expect(screen.getByText('1,500')).toBeInTheDocument();
    });

    it('puts back a number typed as words', async () => {
      const { user, onOps } = await open(tab(own));
      await type(user, 'Value, row 1', 'many');
      await user.tab();
      expect(onOps).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: 'Value, row 1' }).textContent).toBe('12');
    });

    it('keeps the last cell when Enter commits it and adds a row', async () => {
      const { user, onOps } = await open(tab(own));
      await type(user, 'Value, row 2', '7');
      await user.keyboard('{Enter}');
      expect(last(onOps)[0].set).toEqual({ x: ['Q1', 'Q2', ''], series: [{ name: 'Value', values: [12, 7, null] }] });
      expect(screen.getByRole('textbox', { name: 'Value, row 2' }).textContent).toBe('7');
    });

    it('drops an edit of a row the agent has since taken away, or of data now in a table', async () => {
      const user = userEvent.setup();
      const onOps = vi.fn();
      const { rerender } = render(<ChartBlock block={own} tab={tab(own)} editable onOps={onOps} />);
      await user.click(screen.getByRole('button', { name: 'Data' }));
      await user.type(screen.getByRole('textbox', { name: 'Value, row 2' }), '7');
      const shorter = { ...own, x: ['H1'], series: [{ name: 'Value', values: [5] }] };
      rerender(<ChartBlock block={shorter} tab={tab(shorter)} editable onOps={onOps} />);
      const [[op]] = onOps.mock.lastCall;
      expect(op.set(own)).toEqual({ x: ['Q1', 'Q2'], series: [{ name: 'Value', values: [12, 7] }] });
      expect(op.set(shorter)).toBeNull();
      expect(op.set(fromTable('bar'))).toBeNull();
    });

    it('refuses a name another column of the table has, shown or not', async () => {
      const block = fromTable('bar', { source: { table: 'b_t', x: 'Vendor', y: ['Price'] } });
      const { user, onOps } = await open(tab(block));
      const header = screen.getAllByRole('textbox', { name: 'Column name' })[1];
      await user.clear(header);
      await user.type(header, 'quote');
      await user.tab();
      expect(onOps).not.toHaveBeenCalled();
      expect(header.textContent).toBe('Price');
    });

    it('edits only the columns it draws of the doc\'s table, in that table', async () => {
      const block = fromTable('bar', { source: { table: 'b_t', x: 'Vendor', y: ['Price'] } });
      const { user, onOps } = await open(tab(block));
      expect(screen.queryByRole('textbox', { name: 'Quote, row 1' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add column' })).toBeNull();
      await type(user, 'Price, row 2', '300');
      await user.click(screen.getByRole('button', { name: 'Chart' }));
      expect(last(onOps)).toEqual([{ op: 'update_cell', table: 'b_t', row: 'r_2', col: 'c_p', value: '300' }]);
    });

    it('shows its table in the doc on request', async () => {
      const onShowTable = vi.fn();
      const { user } = await open(tab(fromTable('bar')), { onShowTable });
      await user.click(screen.getByRole('button', { name: 'Show its table' }));
      expect(onShowTable).toHaveBeenCalledWith('b_t');
    });

    it('only shows a table the agent is editing', async () => {
      await open(tab(fromTable('bar')), { locked: new Set(['b_t']) });
      expect(screen.getByText('12,000')).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'Price, row 1' })).toBeNull();
    });

    it('can be left when the chart is locked while it is open', async () => {
      const user = userEvent.setup();
      const { rerender } = render(<ChartBlock block={own} tab={tab(own)} editable onOps={() => {}} />);
      await user.click(screen.getByRole('button', { name: 'Data' }));
      rerender(<ChartBlock block={own} tab={tab(own)} editable={false} onOps={() => {}} />);
      await user.click(screen.getByRole('button', { name: 'Chart' }));
      expect(screen.getByRole('img', { name: 'Q' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Data' })).toBeNull();
    });

    it('is not offered while the chart\'s table is gone', () => {
      const block = fromTable('bar', { source: { table: 'b_x', x: 'Gone', y: ['Price'] } });
      render(<ChartBlock block={block} tab={tab(block)} editable onOps={() => {}} />);
      expect(screen.queryByRole('button', { name: 'Data' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Donut' })).toBeInTheDocument();
    });
  });
});
