// DocPane's appearance: the palette button and its settings in the side panel, the page drawn in the
// doc's theme (never the header or the panel), and where a theme puts the tabs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('./docApi');
const draw = vi.hoisted(() => ({ drawMermaid: vi.fn() }));
vi.mock('../markdown/drawMermaid', async (importOriginal) => ({ ...(await importOriginal()), drawMermaid: draw.drawMermaid }));

import DocPane from './DocPane';
import * as api from './docApi';
import { resetDocThemesForTests } from './docThemesStore';

const DARK = { name: 'Dark', font: 'inter', text: '#e6e6e6', background: '#1e1f22', pageWidth: 760, tabs: 'left' };
const HIDDEN_KEY = 'cowork:doc-tabs-hidden:v1';

const doc = ({ rev = 2, theme, tabs = 1 } = {}) => ({
  schema: 'cowork.doc/1',
  id: 'a1',
  title: 'Launch plan',
  rev,
  updated_at: new Date().toISOString(),
  ...(theme ? { theme } : {}),
  tabs: [
    { id: 't_1', title: 'Overview', blocks: [{ id: 'b_1', type: 'paragraph', text: 'We launch.', v: 1 }] },
    ...(tabs > 1 ? [{ id: 't_2', title: 'Budget', blocks: [{ id: 'b_2', type: 'paragraph', text: 'Spend.', v: 1 }] }] : []),
  ],
});
const caps = (extra = {}) => ({ canEdit: true, themes: true, ...extra });
const page = () => document.querySelector('.doc-themed');

beforeEach(() => {
  resetDocThemesForTests();
  localStorage.removeItem(HIDDEN_KEY);
  api.resetDocApi();
  api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities: caps() });
  api.postDocOps.mockImplementation(async (_p, _a, { ops }) => {
    const op = ops[0];
    return {
      doc: doc({ rev: 3, theme: op.op === 'set_theme' && op.theme ? op.theme : undefined }),
      rev: 3,
      results: [],
      undo: [{ op: 'set_theme', theme: null }],
    };
  });
});
afterEach(() => localStorage.removeItem(HIDDEN_KEY));

async function openPanel(user) {
  render(<DocPane projectRef="p1" artifactId="a1" />);
  await user.click(await screen.findByRole('button', { name: 'Appearance' }));
  return screen.findByRole('region', { name: 'Doc appearance' });
}

describe('DocPane appearance', () => {
  it('offers no palette on a server without themes', async () => {
    api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities: { canEdit: true } });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByRole('textbox', { name: 'Title' });
    expect(screen.queryByRole('button', { name: 'Appearance' })).toBeNull();
  });

  it('puts the palette between Export and ⋯, and opens and closes the side panel from it', async () => {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    const palette = await screen.findByRole('button', { name: 'Appearance' });
    const exportMenu = screen.getByRole('button', { name: 'Export' });
    const more = screen.getByRole('button', { name: 'More actions' });
    expect(exportMenu.compareDocumentPosition(palette) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(palette.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(palette).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('region', { name: 'Doc appearance' })).toBeNull();
    await user.click(palette);
    expect(palette).toHaveAttribute('aria-pressed', 'true');
    const settings = screen.getByRole('region', { name: 'Doc appearance' });
    const panel = screen.getByRole('complementary', { name: 'Appearance' });
    expect(panel).toContainElement(settings);
    expect(document.querySelector('.doc-workarea__main').nextElementSibling).toBe(panel);
    expect(palette).toHaveAttribute('aria-controls', panel.id);
    await user.click(palette);
    expect(palette).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Doc appearance' })).toBeNull());
    await user.click(palette);
    await user.click(screen.getByRole('button', { name: 'Close appearance panel' }));
    expect(palette).toHaveFocus();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Doc appearance' })).toBeNull());
    expect(palette).toHaveAttribute('aria-pressed', 'false');
  });

  it('closes the panel when the pane switches to another doc', async () => {
    const user = userEvent.setup();
    const view = render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'Appearance' }));
    await screen.findByRole('region', { name: 'Doc appearance' });
    api.fetchDoc.mockResolvedValue({ doc: { ...doc(), id: 'a2', title: 'Other doc' }, capabilities: caps() });
    view.rerender(<DocPane projectRef="p1" artifactId="a2" />);
    await screen.findByRole('region', { name: 'Other doc' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Doc appearance' })).toBeNull());
  });

  it('draws a doc without a theme as the app does', async () => {
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByRole('textbox', { name: 'Title' });
    expect(page()).not.toHaveAttribute('data-scheme');
    expect(page()).not.toHaveAttribute('style');
    expect(page()).toContainElement(document.querySelector('.doc-body'));
  });

  it('sends a tile\'s theme and draws only the page and its tabs in it', async () => {
    const user = userEvent.setup();
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole('button', { name: 'Dark' }));
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    expect(api.postDocOps.mock.calls[0][2].ops).toEqual([{ op: 'set_theme', theme: DARK }]);
    expect(page()).toHaveAttribute('data-scheme', 'dark');
    expect(page().style.getPropertyValue('--surface')).toBe('#1e1f22');
    expect(page().style.getPropertyValue('--ink')).toBe('#e6e6e6');
    expect(page()).toContainElement(document.querySelector('.doc-page'));
    expect(page()).not.toContainElement(document.querySelector('.doc-header'));
    expect(page()).not.toContainElement(panel);
    expect(document.querySelector('.doc-root')).not.toHaveAttribute('data-scheme');
    expect(within(panel).getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('draws the doc\'s diagrams again in a chosen theme, not in a colour being tried out', async () => {
    const withDiagram = (theme) => {
      const d = doc({ rev: theme ? 3 : 2, theme });
      d.tabs[0].blocks.push({ id: 'b_d', type: 'code', language: 'mermaid', code: 'flowchart LR\n  A --> B', v: 1 });
      return d;
    };
    draw.drawMermaid.mockReset().mockResolvedValue('<svg viewBox="0 0 40 20"></svg>');
    api.fetchDoc.mockResolvedValue({ doc: withDiagram(), capabilities: caps() });
    api.postDocOps.mockImplementation(async (_p, _a, { ops }) => (
      { doc: withDiagram(ops[0].theme), rev: 3, results: [], undo: [] }));
    const user = userEvent.setup();
    const panel = await openPanel(user);
    await screen.findByRole('img', { name: 'Diagram' });
    expect(draw.drawMermaid).toHaveBeenCalledTimes(1);
    fireEvent.input(within(panel).getByLabelText('Background'), { target: { value: '#101010' } });
    expect(page()).toHaveAttribute('data-scheme', 'dark');
    expect(draw.drawMermaid).toHaveBeenCalledTimes(1);
    await user.click(within(panel).getByRole('button', { name: 'Dark' }));
    await waitFor(() => expect(draw.drawMermaid).toHaveBeenCalledTimes(2));
    expect(draw.drawMermaid.mock.calls[1][1].theme.dark).toBe(true);
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    expect(draw.drawMermaid).toHaveBeenCalledTimes(2);
  });

  it('goes back to Default by removing the theme', async () => {
    api.fetchDoc.mockResolvedValue({ doc: doc({ theme: DARK }), capabilities: caps() });
    const user = userEvent.setup();
    const panel = await openPanel(user);
    expect(page()).toHaveAttribute('data-scheme', 'dark');
    await user.click(within(panel).getByRole('button', { name: 'Default' }));
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    expect(api.postDocOps.mock.calls[0][2].ops).toEqual([{ op: 'set_theme', theme: null }]);
    expect(page()).not.toHaveAttribute('data-scheme');
  });

  it('draws a colour while it is picked and sends it once, when the picker commits it', async () => {
    api.fetchDoc.mockResolvedValue({ doc: doc({ theme: DARK }), capabilities: caps() });
    const user = userEvent.setup();
    const panel = await openPanel(user);
    const text = within(panel).getByLabelText('Text color');
    fireEvent.input(text, { target: { value: '#ffcc00' } });
    expect(page().style.getPropertyValue('--ink')).toBe('#ffcc00');
    // Painted, not rendered: the panel still shows the doc's own colour.
    expect(within(panel).getByText('#e6e6e6')).toBeInTheDocument();
    expect(api.postDocOps).not.toHaveBeenCalled();
    fireEvent.change(text, { target: { value: '#ffcc00' } });
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    expect(api.postDocOps.mock.calls[0][2].ops).toEqual([{ op: 'set_theme', theme: { ...DARK, name: 'Custom', text: '#ffcc00' } }]);
    await waitFor(() => expect(within(panel).getByText('#ffcc00')).toBeInTheDocument());
    expect(page().style.getPropertyValue('--ink')).toBe('#ffcc00');
  });

  it('puts the doc\'s own colours back when a picked colour is not committed', async () => {
    api.fetchDoc.mockResolvedValue({ doc: doc({ theme: DARK }), capabilities: caps() });
    const user = userEvent.setup();
    const panel = await openPanel(user);
    const background = within(panel).getByLabelText('Background');
    fireEvent.input(background, { target: { value: '#fafafa' } });
    expect(page()).toHaveAttribute('data-scheme', 'light');
    expect(page().style.getPropertyValue('--surface')).toBe('#fafafa');
    fireEvent.blur(background);
    expect(page()).toHaveAttribute('data-scheme', 'dark');
    expect(page().style.getPropertyValue('--surface')).toBe('#1e1f22');
    expect(api.postDocOps).not.toHaveBeenCalled();
  });

  it('puts the doc\'s own colours back once a committed colour lands, whatever the picker sent after', async () => {
    api.fetchDoc.mockResolvedValue({ doc: doc({ theme: DARK }), capabilities: caps() });
    const custom = { ...DARK, name: 'Custom', text: '#ffcc00' };
    let land;
    api.postDocOps.mockImplementation(() => new Promise((resolve) => {
      land = () => resolve({ doc: doc({ rev: 3, theme: custom }), rev: 3, results: [], undo: [{ op: 'set_theme', theme: DARK }] });
    }));
    const user = userEvent.setup();
    const panel = await openPanel(user);
    const text = within(panel).getByLabelText('Text color');
    // A native picker can blur its input before it sends the colours.
    fireEvent.blur(text);
    fireEvent.input(text, { target: { value: '#ffcc00' } });
    fireEvent.change(text, { target: { value: '#ffcc00' } });
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    fireEvent.input(text, { target: { value: '#00ff00' } });
    expect(page().style.getPropertyValue('--ink')).toBe('#00ff00');
    await act(async () => land());
    expect(page().style.getPropertyValue('--ink')).toBe('#ffcc00');
  });

  it('selects a theme saved from the panel at once, without the "name taken" hint on the way', async () => {
    const custom = { ...DARK, name: 'Custom', text: '#ffcc00' };
    const row = { id: 7, ...custom, name: 'Mine' };
    api.fetchDoc.mockResolvedValue({ doc: doc({ theme: custom }), capabilities: caps() });
    api.createDocTheme.mockResolvedValue(row);
    const user = userEvent.setup();
    const panel = await openPanel(user);
    await user.type(within(panel).getByLabelText('Theme name'), 'Mine');
    const save = within(panel).getByRole('button', { name: 'Save theme' });
    await waitFor(() => expect(save).toBeEnabled());
    api.fetchDocThemes.mockResolvedValue([row]);
    const hints = [];
    const watch = new MutationObserver(() => {
      if (panel.textContent.includes('You already have a theme with this name.')) hints.push(panel.textContent);
    });
    watch.observe(panel, { childList: true, subtree: true, characterData: true });
    try {
      await user.click(save);
      await waitFor(() => expect(within(panel).getByRole('button', { name: 'Mine' })).toHaveAttribute('aria-pressed', 'true'));
      await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    } finally {
      watch.disconnect();
    }
    expect(api.postDocOps.mock.calls[0][2].ops).toEqual([{ op: 'set_theme', theme: { ...custom, name: 'Mine' } }]);
    expect(hints).toEqual([]);
  });

  it('takes Cmd+Z on a colour swatch as the doc\'s undo', async () => {
    const user = userEvent.setup();
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole('button', { name: 'Dark' }));
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(1));
    within(panel).getByLabelText('Text color').focus();
    await user.keyboard('{Meta>}z{/Meta}');
    await waitFor(() => expect(api.postDocOps).toHaveBeenCalledTimes(2));
    expect(api.postDocOps.mock.calls[1][2].ops).toEqual([{ op: 'set_theme', theme: null }]);
  });

  it('opens read-only for someone who cannot edit', async () => {
    api.fetchDoc.mockResolvedValue({ doc: doc(), capabilities: caps({ canEdit: false }) });
    const user = userEvent.setup();
    const panel = await openPanel(user);
    for (const tile of within(within(panel).getByRole('group', { name: 'Theme' })).getAllByRole('button')) {
      expect(tile).toBeDisabled();
    }
    expect(within(panel).getByLabelText('Text color')).toBeDisabled();
  });

  it('draws a version looked at in its own theme, with the panel read-only', async () => {
    const user = userEvent.setup();
    api.fetchDocHistory.mockResolvedValue({
      current: { rev: 2, at: new Date().toISOString(), by: 'user', summary: 'Now' },
      versions: [{ rev: 1, at: new Date(Date.now() - 3_600_000).toISOString(), by: 'user', summary: 'Dark draft' }],
    });
    api.fetchDocVersion.mockResolvedValue(doc({ rev: 1, theme: DARK }));
    const panel = await openPanel(user);
    expect(page()).not.toHaveAttribute('data-scheme');
    await user.click(screen.getByRole('button', { name: 'Version history' }));
    await user.click(await screen.findByRole('menuitem', { name: /Dark draft/ }));
    await waitFor(() => expect(page()).toHaveAttribute('data-scheme', 'dark'));
    expect(within(panel).getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: 'Dark' })).toBeDisabled();
  });
});

describe('DocPane tab positions', () => {
  const themed = (tabs) => ({ ...DARK, name: 'Custom', tabs });

  it('puts the rail after the page for tabs on the right', async () => {
    api.fetchDoc.mockResolvedValue({ doc: doc({ tabs: 2, theme: themed('right') }), capabilities: caps() });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    const rail = await screen.findByRole('navigation', { name: 'Tabs' });
    expect(rail).toHaveClass('doc-tabs--right');
    expect(rail.previousElementSibling).toHaveClass('doc-scroll');
    expect(document.querySelector('.doc-body')).toHaveAttribute('data-tabs-side', 'right');
  });

  it('puts the Show tabs button on the right for a folded rail on the right', async () => {
    localStorage.setItem(HIDDEN_KEY, '1');
    api.fetchDoc.mockResolvedValue({ doc: doc({ tabs: 2, theme: themed('right') }), capabilities: caps() });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    const show = await screen.findByRole('button', { name: /Show tabs/ });
    expect(document.querySelector('.doc-body')).toHaveAttribute('data-tabs-side', 'right');
    expect(document.querySelector('.doc-body')).toHaveAttribute('data-tabs-hidden');
    expect(show.querySelector('svg')).toHaveClass('lucide-panel-right-open');
  });

  it('shows the strip over the page for tabs on top, with no fold even if one was kept', async () => {
    localStorage.setItem(HIDDEN_KEY, '1');
    api.fetchDoc.mockResolvedValue({ doc: doc({ tabs: 2, theme: themed('top') }), capabilities: caps() });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByRole('tab', { name: 'Budget' });
    expect(document.querySelector('.doc-body[data-tabs-side="top"] .doc-tabstrip')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Show tabs/ })).toBeNull();
    expect(document.querySelector('.doc-body')).not.toHaveAttribute('data-tabs-hidden');
    expect(screen.getByRole('button', { name: 'Budget options' })).toBeInTheDocument();
  });

  it('shows no tabs for a doc of one tab', async () => {
    api.fetchDoc.mockResolvedValue({ doc: doc({ theme: themed('top') }), capabilities: caps() });
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await screen.findByRole('textbox', { name: 'Title' });
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('uses the strip while the side panel leaves the rail no room', async () => {
    let observed;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb) { this.cb = cb; }
      observe(el) { if (el.classList?.contains('doc-root')) observed = this.cb; }
      disconnect() {}
    });
    try {
      const user = userEvent.setup();
      api.fetchDoc.mockResolvedValue({ doc: doc({ tabs: 2, theme: themed('right') }), capabilities: caps() });
      render(<DocPane projectRef="p1" artifactId="a1" />);
      await screen.findByRole('navigation', { name: 'Tabs' });
      const target = screen.getByRole('region', { name: 'Launch plan' });
      const resize = (width) => act(() => observed([{ target, contentRect: { width } }]));
      resize(800);
      expect(screen.getByRole('navigation', { name: 'Tabs' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Appearance' }));
      expect(screen.queryByRole('navigation', { name: 'Tabs' })).toBeNull();
      expect(document.querySelector('.doc-tabstrip')).toBeInTheDocument();
      resize(1200);
      expect(screen.getByRole('navigation', { name: 'Tabs' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses the strip in a narrow pane whatever the theme says', async () => {
    let observed;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb) { this.cb = cb; }
      observe(el) { if (el.classList?.contains('doc-root')) observed = this.cb; }
      disconnect() {}
    });
    try {
      api.fetchDoc.mockResolvedValue({ doc: doc({ tabs: 2, theme: themed('right') }), capabilities: caps() });
      render(<DocPane projectRef="p1" artifactId="a1" />);
      await screen.findByRole('navigation', { name: 'Tabs' });
      const pane = screen.getByRole('region', { name: 'Launch plan' });
      act(() => observed([{ target: pane, contentRect: { width: 500 } }]));
      expect(screen.queryByRole('navigation', { name: 'Tabs' })).toBeNull();
      expect(document.querySelector('.doc-tabstrip')).toBeInTheDocument();
      expect(document.querySelector('.doc-body')).not.toHaveAttribute('data-tabs-side');
      // Renamed and managed from the strip as from the rail.
      expect(screen.getByRole('button', { name: 'Budget options' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
