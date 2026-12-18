import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, within, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import GalleryColumn from './GalleryColumn';
import { changeLocale } from '../../../lib/i18n';
import { readGalleryManifest } from './galleryManifest';
import { ALL_CATEGORIES } from './galleryFilter';
import { TASK_MODES } from '../taskmodes/taskModes';
import { sampleId } from '../../lib/consoleHandoff';

const { trackGalleryExampleOpened, trackGallerySearched } = vi.hoisted(() => ({
  trackGalleryExampleOpened: vi.fn(),
  trackGallerySearched: vi.fn(),
}));
vi.mock('../../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackGalleryExampleOpened,
  trackGallerySearched,
}));

const CONSOLE = 'https://console.example.test';
const entry = (over) => ({
  category: 'Sales and research', badge: 'Brief and email', description: 'A brief and a first email.', needs: 'Nothing', start: 'send',
  thumbnail: '/gallery-examples/thumbs/x.webp', answer: { blocks: [{ type: 'paragraph', text: 'The brief is done.' }] },
  run: { model: 'MindsHub Air', seconds: 187 }, ...over,
});
const manifest = readGalleryManifest({
  version: 1,
  sections: [
    { category: 'Sales and research', line: '', ids: ['research-a-prospect-and-draft-outreach'] },
    { category: 'Your documents', line: '', ids: ['turn-a-bank-statement-into-a-spreadsheet'] },
    { category: 'Plans and dashboards', line: '', ids: ['build-a-project-rollout-timeline'] },
  ],
  startHere: ['build-a-project-rollout-timeline'],
  entries: [
    entry({ id: 'research-a-prospect-and-draft-outreach', mode: 'wide-research', title: 'Research a prospect and draft outreach' }),
    entry({
      id: 'turn-a-bank-statement-into-a-spreadsheet', mode: 'spreadsheet', title: 'Turn a bank statement into a spreadsheet',
      category: 'Your documents', badge: 'Workbook', needs: 'Nothing, or your statement', start: 'fill',
      files: [{ label: 'The workbook', name: 's.xlsx', what: 'One row per transaction', href: '/gallery-examples/s.xlsx' }],
    }),
    entry({
      id: 'build-a-project-rollout-timeline', mode: 'visualization', title: 'Plan a project rollout timeline',
      category: 'Plans and dashboards', badge: 'Live app', answer: undefined,
      example: { src: '/gallery-examples/rollout.html', viewUrl: 'https://view.example.test/v/1', noun: 'app' },
    }),
  ],
}, `${CONSOLE}/gallery-examples/manifest.json`);

const setup = (props = {}) => {
  const handlers = { onHide: vi.fn(), onStart: vi.fn(), onOwnWork: vi.fn(), openExternal: vi.fn(), onRetry: vi.fn() };
  render(<GalleryColumn manifest={manifest} {...handlers} {...props} />);
  return { ...handlers, user: userEvent.setup() };
};

const rows = () => screen.getAllByRole('button').filter((b) => /Research a prospect|bank statement|rollout timeline/.test(b.textContent));

beforeEach(() => {
  trackGalleryExampleOpened.mockClear();
  trackGallerySearched.mockClear();
});

describe('GalleryColumn list', () => {
  it('shows Start here, then every example, with tabs that count them', () => {
    setup();
    expect(screen.getByText('Start here')).toBeInTheDocument();
    expect(rows().map((b) => b.textContent)).toEqual([
      expect.stringContaining('Plan a project rollout timeline'),
      expect.stringContaining('Research a prospect'),
      expect.stringContaining('bank statement'),
      expect.stringContaining('Plan a project rollout timeline'),
    ]);
    expect(screen.getByRole('tab', { name: 'All 3' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Your documents 1' })).toBeInTheDocument();
  });

  it('searches as the person types, says how many match, and records the search once it settles', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = setup();
    await user.type(screen.getByRole('searchbox', { name: 'Search examples' }), 'excel');
    expect(screen.getByText('1 example matches')).toBeInTheDocument();
    expect(screen.queryByText('Start here')).not.toBeInTheDocument();
    expect(rows()).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'Sales and research 0' })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1100); });
    expect(trackGallerySearched).toHaveBeenCalledTimes(1);
    expect(trackGallerySearched).toHaveBeenCalledWith(5, 1);
    vi.useRealTimers();
  });

  it('records a settled search once, even when a tab is clicked while searching', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = setup();
    await user.type(screen.getByRole('searchbox', { name: 'Search examples' }), 'a');
    act(() => { vi.advanceTimersByTime(1100); });
    expect(trackGallerySearched).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('tab', { name: /^Your documents/ }));
    act(() => { vi.advanceTimersByTime(1100); });
    expect(trackGallerySearched).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('titles the list and offers ideas', () => {
    render(<GalleryColumn manifest={manifest} onHide={vi.fn()} onStart={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Use Case Gallery' })).toBeInTheDocument();
    expect(screen.getByText(/^Running out of ideas\?/)).toBeInTheDocument();
  });

  it('narrows to a tab', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('tab', { name: 'Your documents 1' }));
    expect(rows().map((b) => b.textContent)).toEqual([expect.stringContaining('bank statement')]);
  });

  it('says when nothing matches', async () => {
    const { user } = setup();
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
  });

  it('folds with the close button and with Escape', async () => {
    const { user, onHide } = setup();
    await user.click(screen.getByRole('button', { name: 'Hide the gallery' }));
    expect(onHide).toHaveBeenLastCalledWith('button');
    screen.getByRole('searchbox').focus();
    await user.keyboard('{Escape}');
    expect(onHide).toHaveBeenLastCalledWith('escape');
  });

  it('says the examples cannot load, and offers to try again', async () => {
    const { user, onRetry } = setup({ manifest: null, failure: 'network' });
    expect(screen.getByText("The examples can't load right now.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('does not pull focus back when the list arrives after the person moved on', async () => {
    const user = userEvent.setup();
    const props = { onHide: vi.fn(), onStart: vi.fn(), onRetry: vi.fn() };
    const { rerender } = render(<><input aria-label="Composer" /><GalleryColumn manifest={null} failure="network" {...props} /></>);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    rerender(<><input aria-label="Composer" /><GalleryColumn manifest={null} failure="network" {...props} /></>);
    await user.click(screen.getByRole('textbox', { name: 'Composer' }));
    rerender(<><input aria-label="Composer" /><GalleryColumn manifest={manifest} failure={null} {...props} /></>);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Composer' }));
  });

  it('keeps focus in the column while Try again loads the list, then puts it in the search box', async () => {
    const user = userEvent.setup();
    const onHide = vi.fn();
    const props = { onHide, onStart: vi.fn(), onRetry: vi.fn() };
    const { rerender } = render(<GalleryColumn manifest={null} failure="network" {...props} />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    rerender(<GalleryColumn manifest={null} failure={null} {...props} />);
    expect(screen.getByRole('complementary')).toContainElement(document.activeElement);
    rerender(<GalleryColumn manifest={manifest} failure={null} {...props} />);
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    await user.keyboard('{Escape}');
    expect(onHide).toHaveBeenLastCalledWith('escape');
  });

  it('opened before the list has loaded, keeps focus in the column, then puts it in the search box', async () => {
    const user = userEvent.setup();
    const onHide = vi.fn();
    const props = { onHide, onStart: vi.fn(), onRetry: vi.fn(), focusSearch: true };
    const { rerender } = render(<GalleryColumn manifest={null} {...props} />);
    expect(screen.getByRole('complementary')).toContainElement(document.activeElement);
    rerender(<GalleryColumn manifest={manifest} {...props} />);
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    await user.keyboard('{Escape}');
    expect(onHide).toHaveBeenLastCalledWith('escape');
  });
});

describe('GalleryColumn example', () => {
  it('opens an example, steps through the list, and goes back to the same search', async () => {
    const { user } = setup();
    await user.type(screen.getByRole('searchbox'), 'a');
    await user.click(rows()[0]);
    expect(trackGalleryExampleOpened).toHaveBeenLastCalledWith('research-a-prospect-and-draft-outreach', 'search');
    expect(screen.getByRole('heading', { name: 'Research a prospect and draft outreach' })).toBeInTheDocument();
    expect(screen.getByText('1 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous example' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Next example' }));
    expect(screen.getByRole('heading', { name: 'Turn a bank statement into a spreadsheet' })).toBeInTheDocument();
    expect(trackGalleryExampleOpened).toHaveBeenLastCalledWith('turn-a-bank-statement-into-a-spreadsheet', 'step');

    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('heading', { name: 'Plan a project rollout timeline' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Results for “a”/ }));
    expect(screen.getByRole('searchbox')).toHaveValue('a');
  });

  it('moves focus into an opened example, so Escape and the arrow keys keep working', async () => {
    const { user, onHide } = setup();
    await user.click(rows()[1]);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Research a prospect and draft outreach' }));
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('heading', { name: 'Turn a bank statement into a spreadsheet' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onHide).toHaveBeenLastCalledWith('escape');
  });

  it('reopened where the person left an example, puts focus on it so Escape folds the column', async () => {
    const { user, onHide } = setup({
      focusSearch: true,
      place: { query: '', category: ALL_CATEGORIES, openId: 'research-a-prospect-and-draft-outreach' },
      onPlaceChange: vi.fn(),
    });
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Research a prospect and draft outreach' }));
    await user.keyboard('{Escape}');
    expect(onHide).toHaveBeenLastCalledWith('escape');
  });

  it('reopened on an example before the list has loaded, puts focus on the example once it arrives', () => {
    const props = {
      onHide: vi.fn(), onStart: vi.fn(), focusSearch: true, onPlaceChange: vi.fn(),
      place: { query: '', category: ALL_CATEGORIES, openId: 'research-a-prospect-and-draft-outreach' },
    };
    const { rerender } = render(<GalleryColumn manifest={null} {...props} />);
    expect(screen.getByRole('complementary')).toContainElement(document.activeElement);
    rerender(<GalleryColumn manifest={manifest} {...props} />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Research a prospect and draft outreach' }));
  });

  it('asked for again while open, moves focus back into the column', async () => {
    const user = userEvent.setup();
    const onHide = vi.fn();
    const props = { manifest, onHide, onStart: vi.fn() };
    const { rerender } = render(<><input aria-label="Composer" /><GalleryColumn {...props} focusSearch={1} /></>);
    await user.click(screen.getByRole('textbox', { name: 'Composer' }));
    rerender(<><input aria-label="Composer" /><GalleryColumn {...props} focusSearch={2} /></>);
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    await user.keyboard('{Escape}');
    expect(onHide).toHaveBeenLastCalledWith('escape');
  });

  it('opened on the list, puts focus in the search box', () => {
    setup({ focusSearch: true });
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  });

  it('shows a written result with what Cowork made and starts from it', async () => {
    const { user, onStart } = setup();
    await user.click(rows()[1]);
    expect(screen.getByText('The brief is done.')).toBeInTheDocument();
    expect(screen.getByText(/Built with MindsHub Air · About 3 minutes/)).toBeInTheDocument();
    expect(screen.getByText('Runs it now on sample data, as a new task.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try this example' }));
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: 'research-a-prospect-and-draft-outreach' }), true);
  });

  it('says a report that refreshes runs on public data, not a sample', async () => {
    const rates = readGalleryManifest({
      version: 1, sections: [], startHere: [],
      entries: [entry({ id: 'a-report-that-updates-itself', mode: 'reports', title: 'Make a report that updates itself' })],
    }, `${CONSOLE}/gallery-examples/manifest.json`);
    const { user } = setup({ manifest: rates });
    await user.click(screen.getByRole('button', { name: /Make a report that updates itself/ }));
    expect(screen.getByText('Runs it now on public data, as a new task.')).toBeInTheDocument();
  });

  it('only fills the box for an example that can take the person\'s file', async () => {
    const { user, onStart } = setup();
    await user.click(rows()[2]);
    expect(screen.queryByRole('button', { name: 'Try this example' })).not.toBeInTheDocument();
    expect(screen.getByText('Puts the message in the box. Nothing runs until you press Send.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start from this example' }));
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: 'turn-a-bank-statement-into-a-spreadsheet' }), false);
  });

  it('starts as the list says, whatever its needs copy reads', async () => {
    const { user } = setup({ manifest: readGalleryManifest({
      version: 1,
      sections: [{ category: 'Sales and research', line: '', ids: ['research-a-prospect-and-draft-outreach', 'turn-a-bank-statement-into-a-spreadsheet'] }],
      startHere: [],
      entries: [
        entry({ id: 'research-a-prospect-and-draft-outreach', mode: 'wide-research', title: 'Research a prospect and draft outreach', needs: 'No files needed', start: 'send' }),
        entry({ id: 'turn-a-bank-statement-into-a-spreadsheet', mode: 'spreadsheet', title: 'Turn a bank statement into a spreadsheet', needs: 'Nothing', start: 'fill' }),
      ],
    }, `${CONSOLE}/gallery-examples/manifest.json`) });
    await user.click(rows()[0]);
    expect(screen.getByRole('button', { name: 'Try this example' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use my own file' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next example' }));
    expect(screen.getByRole('button', { name: 'Start from this example' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use my own file' })).toBeInTheDocument();
  });

  it.each([
    ['files already attached on Home', { filesAttached: true }],
    ['no provider set up yet', { setupNeeded: true }],
  ])('offers Start, not Try, with %s, and starts it without a send', async (_name, props) => {
    const { user, onStart } = setup(props);
    await user.click(rows()[1]);
    expect(screen.queryByRole('button', { name: 'Try this example' })).not.toBeInTheDocument();
    expect(screen.getByText('Puts the message in the box. Nothing runs until you press Send.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start from this example' }));
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: 'research-a-prospect-and-draft-outreach' }), false);
  });

  it('opens a live example in the browser and frames nothing', async () => {
    const { user, openExternal } = setup();
    await user.click(rows()[0]);
    expect(document.querySelector('iframe')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open it in your browser' }));
    expect(openExternal).toHaveBeenCalledWith('https://view.example.test/v/1');
  });

  it('offers the own-work start only for examples that take a file, and downloads from the console', async () => {
    const { user, onOwnWork, openExternal } = setup();
    await user.click(rows()[2]);
    await user.click(screen.getByRole('button', { name: 'Download' }));
    expect(openExternal).toHaveBeenCalledWith(`${CONSOLE}/gallery-examples/s.xlsx`);
    await user.click(screen.getByRole('button', { name: 'Use my own file' }));
    expect(onOwnWork).toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Previous example' }));
    expect(screen.queryByRole('button', { name: 'Use my own file' })).not.toBeInTheDocument();
  });

  it('draws a written result as chat draws an answer, keeping its text literal', async () => {
    const { user } = setup({ manifest: readGalleryManifest({
      version: 1, sections: [{ category: 'Your documents', line: '', ids: ['summarize-a-document-and-draft-my-reply'] }], startHere: [],
      entries: [entry({
        id: 'summarize-a-document-and-draft-my-reply', mode: 'wide-research', title: 'Summarize a document', category: 'Your documents',
        answer: { blocks: [
          { type: 'heading', text: 'Summary' },
          { type: 'table', columns: ['Term', 'Current'], rows: [['Price', '$4.80/lb'], ['Pipe | cell', '—']] },
          { type: 'paragraph', text: 'About ~$420/month, or ~$5,000/year, with *no* change.' },
          { type: 'list', ordered: true, items: ['Decide by Friday.'] },
        ] },
      })],
    }, `${CONSOLE}/gallery-examples/manifest.json`) });
    await user.click(screen.getAllByRole('button').find((b) => /Summarize a document/.test(b.textContent)));
    expect(screen.getByRole('heading', { name: 'Summary' })).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Term', 'Current']);
    expect(within(table).getByRole('cell', { name: 'Pipe | cell' })).toBeInTheDocument();
    expect(screen.getByText('About ~$420/month, or ~$5,000/year, with *no* change.')).toBeInTheDocument();
    expect(document.querySelector('del, s, .katex, em')).toBeNull();
    expect(within(screen.getByRole('list')).getByText('Decide by Friday.')).toBeInTheDocument();
  });

  it('going back puts focus on the example the person left, so Escape still folds the column', async () => {
    const { user, onHide } = setup();
    await user.type(screen.getByRole('searchbox'), 'a');
    await user.click(rows()[1]);
    await user.click(screen.getByRole('button', { name: /Results for “a”/ }));
    expect(document.activeElement).toBe(rows()[1]);
    await user.keyboard('{Escape}');
    expect(onHide).toHaveBeenLastCalledWith('escape');

    await user.click(rows()[0]);
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    await user.click(within(crumbs).getByRole('button', { name: 'Use Case Gallery' }));
    expect(document.activeElement).toBe(rows()[0]);
  });

  it('stepping onto the first or last example keeps focus in the column', async () => {
    const { user, onHide } = setup();
    await user.click(rows()[2]);
    await user.click(screen.getByRole('button', { name: 'Next example' }));
    expect(screen.getByRole('button', { name: 'Next example' })).toBeDisabled();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Plan a project rollout timeline' }));
    await user.click(screen.getByRole('button', { name: 'Previous example' }));
    await user.click(screen.getByRole('button', { name: 'Previous example' }));
    expect(screen.getByRole('button', { name: 'Previous example' })).toBeDisabled();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Research a prospect and draft outreach' }));
    await user.keyboard('{Escape}');
    expect(onHide).toHaveBeenLastCalledWith('escape');
  });

  it('stepping to the last example with the arrow key from the Next button keeps focus in the column', async () => {
    const { user } = setup();
    await user.click(rows()[2]);
    screen.getByRole('button', { name: 'Next example' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: 'Next example' })).toBeDisabled();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Plan a project rollout timeline' }));
  });

  it('an arrow step onto an end leaves focus on the other step button, which stays enabled', async () => {
    const { user, onHide } = setup();
    await user.click(rows()[2]);
    const previous = screen.getByRole('button', { name: 'Previous example' });
    previous.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('heading', { name: 'Plan a project rollout timeline' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next example' })).toBeDisabled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Previous example' }));
    await user.keyboard('{Escape}');
    expect(onHide).toHaveBeenLastCalledWith('escape');

    await user.click(screen.getByRole('button', { name: 'Previous example' }));
    screen.getByRole('button', { name: 'Next example' }).focus();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next example' }));
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('heading', { name: 'Research a prospect and draft outreach' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous example' })).toBeDisabled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next example' }));
  });

  it('stepping onto the last example when the click did not focus the button (Safari) puts focus on the example', async () => {
    const { user } = setup();
    await user.click(rows()[2]);
    document.activeElement.blur();
    fireEvent.click(screen.getByRole('button', { name: 'Next example' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Plan a project rollout timeline' }));
  });

  it('going back from a Start here example returns to that row, not the same example further down', async () => {
    const { user } = setup();
    const startHere = rows()[0];
    expect(startHere).toHaveTextContent('Plan a project rollout timeline');
    await user.click(startHere);
    await user.click(screen.getByRole('button', { name: 'All examples' }));
    expect(document.activeElement).toBe(rows()[0]);
  });

  it('going back from a Start here example after a fold still returns to that row', async () => {
    const user = userEvent.setup();
    function Folding() {
      const [place, setPlace] = useState({ query: '', category: ALL_CATEGORIES, openId: null });
      const [shown, setShown] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setShown((v) => !v)}>Fold</button>
          {shown && <GalleryColumn manifest={manifest} onHide={vi.fn()} onStart={vi.fn()} place={place} onPlaceChange={setPlace} />}
        </>
      );
    }
    render(<Folding />);
    await user.click(rows()[0]);
    await user.click(screen.getByRole('button', { name: 'Fold' }));
    await user.click(screen.getByRole('button', { name: 'Fold' }));
    await user.click(screen.getByRole('button', { name: 'All examples' }));
    expect(document.activeElement).toBe(rows()[0]);
    expect(rows()[0]).toHaveTextContent('Plan a project rollout timeline');
  });

  it('jumps to a category from the breadcrumb', async () => {
    const { user } = setup();
    await user.click(rows()[2]);
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    await user.click(within(crumbs).getByRole('button', { name: 'Your documents' }));
    expect(screen.getByRole('tab', { name: 'Your documents 1' })).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(rows()[0]);
    expect(rows()[0]).toHaveTextContent('Turn a bank statement into a spreadsheet');
  });
});

/* Picking a use case opens the column on it: a header with the way back to
   the use cases, then its finished examples, then its sample prompts. */
describe('GalleryColumn on a use case', () => {
  function OnUseCase({ mode = 'spreadsheet', ...props }) {
    const [place, setPlace] = useState({ query: '', category: ALL_CATEGORIES, mode, openId: null, openedFrom: null });
    return <GalleryColumn manifest={manifest} place={place} onPlaceChange={setPlace} onHide={vi.fn()} {...props} />;
  }
  const section = (name) => screen.queryByRole('region', { name });

  it('heads the view with the use case, its icon and a way back, with no search or tabs', () => {
    render(<OnUseCase mode="slides" onStart={vi.fn()} />);
    const header = screen.getByTestId('use-case-header');
    expect(within(header).getByRole('heading', { level: 2, name: 'Slides' })).toBeInTheDocument();
    expect(header.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
    expect(within(header).getByText('A finished presentation you can present, share by link or print to PDF.')).toBeInTheDocument();
    // The column is named by the use case.
    expect(screen.getByRole('complementary', { name: 'Slides' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to use cases' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide the gallery' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Use Case Gallery' })).toBeNull();
    expect(screen.queryByText(/^Running out of ideas\?/)).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('heads a use case with no summary with its name alone', () => {
    render(<OnUseCase mode="website" onStart={vi.fn()} />);
    const header = screen.getByTestId('use-case-header');
    expect(within(header).getByRole('heading', { level: 2, name: 'Website' })).toBeInTheDocument();
    expect(header.querySelector('p')).toBeNull();
  });

  it('lists its finished example and its sample prompts in separate sections', () => {
    render(<OnUseCase onStart={vi.fn()} />);
    const finished = section('See one finished');
    const prompts = section('Or start from a prompt');
    const idsIn = (el) => Array.from(el.querySelectorAll('[data-entry-id]')).map((row) => row.dataset.entryId);
    expect(idsIn(finished)).toEqual(['turn-a-bank-statement-into-a-spreadsheet']);
    // The finished example is a card with its picture and its meta line.
    expect(finished.querySelector('img')).not.toBeNull();
    expect(within(finished).getByRole('button', { name: /Turn a bank statement into a spreadsheet/ })).toHaveTextContent('Workbook · About 3 minutes');
    expect(idsIn(prompts).length).toBeGreaterThan(0);
    expect(idsIn(prompts).every((id) => id.startsWith('sample:spreadsheet:'))).toBe(true);
    // A prompt is a compact row: no picture, a small icon before its text and
    // the arrow that says it fills the box.
    expect(prompts.querySelector('img')).toBeNull();
    for (const row of prompts.querySelectorAll('[data-entry-id]')) expect(row.querySelectorAll('svg')).toHaveLength(2);
    // Each is listed once, in its section.
    expect(document.querySelectorAll('[data-entry-id]')).toHaveLength(idsIn(finished).length + idsIn(prompts).length);
    expect(Boolean(finished.compareDocumentPosition(prompts) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(document.querySelector('[data-entry-id="research-a-prospect-and-draft-outreach"]')).toBeNull();
  });

  it('hides the finished section, heading and all, when the use case has no finished example', () => {
    render(<OnUseCase mode="website" onStart={vi.fn()} />);
    expect(section('See one finished')).toBeNull();
    expect(screen.queryByText('See one finished')).toBeNull();
    expect(section('Or start from a prompt')).not.toBeNull();
  });

  it('hides the prompts section, heading and all, when every prompt is a finished example', () => {
    const ids = TASK_MODES.find((m) => m.id === 'spreadsheet').samples.map((sample) => sampleId(sample.label));
    const allShown = readGalleryManifest({
      version: 1,
      sections: [{ category: 'Your documents', line: '', ids }],
      startHere: [],
      entries: ids.map((id) => entry({ id, mode: 'spreadsheet', title: id, category: 'Your documents' })),
    }, `${CONSOLE}/gallery-examples/manifest.json`);
    expect(allShown.entries).toHaveLength(ids.length);
    render(<OnUseCase manifest={allShown} onStart={vi.fn()} />);
    expect(section('See one finished')).not.toBeNull();
    expect(section('Or start from a prompt')).toBeNull();
    expect(screen.queryByText('Or start from a prompt')).toBeNull();
  });

  it('opens a finished example from its card, and fills the box from a prompt', async () => {
    const onStart = vi.fn();
    render(<OnUseCase onStart={onStart} />);
    const user = userEvent.setup();
    await user.click(section('Or start from a prompt').querySelector('[data-entry-id]'));
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ isSample: true }), false);
    expect(screen.queryByRole('button', { name: /All examples/ })).toBeNull();
    await user.click(within(section('See one finished')).getByRole('button', { name: /bank statement/ }));
    expect(screen.getByRole('button', { name: /All examples/ })).toBeInTheDocument();
    expect(trackGalleryExampleOpened).toHaveBeenCalledWith('turn-a-bank-statement-into-a-spreadsheet', 'list');
  });

  it('steps through its finished examples only, never into the prompts', async () => {
    const onStart = vi.fn();
    render(<OnUseCase onStart={onStart} />);
    const user = userEvent.setup();
    await user.click(within(section('See one finished')).getByRole('button', { name: /bank statement/ }));
    expect(screen.getByText('1 of 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next example' })).toBeDisabled();
    await user.keyboard('{ArrowRight}');
    expect(onStart).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 3, name: 'Turn a bank statement into a spreadsheet' })).toBeInTheDocument();
  });

  it('steps between two finished examples of the use case', async () => {
    const ids = TASK_MODES.find((m) => m.id === 'spreadsheet').samples.slice(0, 2).map((sample) => sampleId(sample.label));
    const two = readGalleryManifest({
      version: 1,
      sections: [{ category: 'Your documents', line: '', ids }],
      startHere: [],
      entries: ids.map((id) => entry({ id, mode: 'spreadsheet', title: `Finished ${id}`, category: 'Your documents' })),
    }, `${CONSOLE}/gallery-examples/manifest.json`);
    const onStart = vi.fn();
    render(<OnUseCase manifest={two} onStart={onStart} />);
    const user = userEvent.setup();
    await user.click(within(section('See one finished')).getByRole('button', { name: new RegExp(`Finished ${ids[0]}`) }));
    expect(screen.getByText('1 of 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next example' }));
    expect(screen.getByText('2 of 2')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: `Finished ${ids[1]}` })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next example' })).toBeDisabled();
    expect(onStart).not.toHaveBeenCalled();
  });

  it('names the use case in an example\'s breadcrumb, which goes back to all of it', async () => {
    render(<OnUseCase onStart={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(within(section('See one finished')).getByRole('button', { name: /bank statement/ }));
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).queryByRole('button', { name: 'Your documents' })).toBeNull();
    await user.click(within(crumbs).getByRole('button', { name: 'Spreadsheet' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Spreadsheet' })).toBeInTheDocument();
    expect(section('See one finished')).not.toBeNull();
    expect(section('Or start from a prompt')).not.toBeNull();
  });

  it('the gallery crumb in an example of the use case goes to the list of use cases and tells Home', async () => {
    const onClearMode = vi.fn();
    render(<OnUseCase onStart={vi.fn()} onClearMode={onClearMode} />);
    const user = userEvent.setup();
    await user.click(within(section('See one finished')).getByRole('button', { name: /bank statement/ }));
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Use Case Gallery' }));
    expect(onClearMode).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('use-case-header')).toBeNull();
    expect(screen.queryByRole('button', { name: /All examples/ })).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Use Case Gallery' })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search examples' })).toHaveFocus();
  });

  it('"All examples" in an example of the use case goes back to the use case', async () => {
    const onClearMode = vi.fn();
    render(<OnUseCase onStart={vi.fn()} onClearMode={onClearMode} />);
    const user = userEvent.setup();
    await user.click(within(section('See one finished')).getByRole('button', { name: /bank statement/ }));
    await user.click(screen.getByRole('button', { name: /All examples/ }));
    expect(onClearMode).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 2, name: 'Spreadsheet' })).toBeInTheDocument();
  });

  it('"Use cases" goes back to every use case and tells Home', async () => {
    const onClearMode = vi.fn();
    render(<OnUseCase onStart={vi.fn()} onClearMode={onClearMode} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back to use cases' }));
    expect(onClearMode).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('use-case-header')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Use Case Gallery' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').length).toBeGreaterThan(0);
    expect(screen.getByRole('searchbox', { name: 'Search examples' })).toHaveFocus();
    expect(document.querySelector('[data-entry-id^="sample:"]')).toBeNull();
    expect(document.querySelector('[data-entry-id="research-a-prospect-and-draft-outreach"]')).not.toBeNull();
  });

  it('puts focus on "Use cases" when it opens on a use case', () => {
    render(<OnUseCase onStart={vi.fn()} focusSearch />);
    expect(screen.getByRole('button', { name: 'Back to use cases' })).toHaveFocus();
  });
});

/* The use cases translate: Cowork's own words for a sample card, and in
   another language an example reads by the prompt it starts from, since the
   console publishes its titles in English only. */
describe('GalleryColumn in another language', () => {
  afterEach(async () => { await act(async () => { await changeLocale('en'); }); });

  it('shows the cards in the reader\'s language', async () => {
    await act(async () => { await changeLocale('es'); });
    function OnUseCase() {
      const [place, setPlace] = useState({ query: '', category: ALL_CATEGORIES, mode: 'spreadsheet', openId: null, openedFrom: null });
      return <GalleryColumn manifest={manifest} place={place} onPlaceChange={setPlace} onHide={vi.fn()} onStart={vi.fn()} />;
    }
    render(<OnUseCase />);
    const titles = Array.from(document.querySelectorAll('[data-entry-id] .font-semibold')).map((el) => el.textContent);
    expect(titles).not.toContain('Turn a bank statement into a spreadsheet');
    expect(titles).not.toContain('Clean up my spreadsheet and chart it');
    expect(screen.queryByRole('heading', { level: 2, name: 'Spreadsheet' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Mira uno terminado' })).toBeInTheDocument();
  });
});

