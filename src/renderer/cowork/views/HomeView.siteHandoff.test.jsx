// A website sign-up button opens Home on the use case the visitor
// came for: selected in the box, nothing placed or sent, and the gallery open
// on it where the gallery is offered. It applies once, and the arrival records
// where the visitor came from.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState, StrictMode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import HomeView from './HomeView';
import { captureConsoleHandoff, findSample } from '../lib/consoleHandoff';
import { findArrival } from '../components/taskmodes/taskModes';
import { captureSignupWelcome } from '../lib/signupWelcome';
import { __resetDraftsForTests, setDraft } from '../lib/draftStore';
import { reset as resetOnboarding } from '../components/onboarding/onboardingStore';

const { trackComposerReady, setEntryAttribution, trackSignupLanded } = vi.hoisted(() => ({
  trackComposerReady: vi.fn(),
  setEntryAttribution: vi.fn(),
  trackSignupLanded: vi.fn(),
}));
vi.mock('../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackComposerReady,
  setEntryAttribution,
  trackSignupLanded,
}));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => []) };
});

vi.mock('../components/gallery/ArrivalExample', () => ({ default: () => <div data-testid="arrival-example" /> }));

const REMOVE_SLIDES = { name: 'Remove Slides mode' };
const ARRIVAL = { useCase: 'slides', start: 'make', landing: 'slides-maker', campaign: 'pres-q4', content: 'ad-7', via: 'link' };
const LINK = '?from=site&usecase=slides&start=make&landing=slides-maker&campaign=pres-q4&content=ad-7';

// App's side: whether the gallery is offered here and whether its list has
// loaded (onShowUseCase is App's `gallery.available ? gallery.showFor : null`).
function Home({ onSend = vi.fn(async () => true), showFor, galleryOffered = true, available = true, configReady = true, codingModeEnabled = false, onHoldUseCaseStart }) {
  const [prefill, setPrefill] = useState(null);
  return (
    <HomeView
      onSend={onSend}
      activeTasks={[]}
      onSelectTask={vi.fn()}
      onClearActive={vi.fn()}
      project={{ name: 'general' }}
      projects={[{ name: 'general' }]}
      models={[]}
      onProjectChange={vi.fn()}
      onModelChange={vi.fn()}
      configReady={configReady}
      onOpenSettings={vi.fn()}
      serverOnline
      skipIntro
      prefill={prefill}
      onPrefill={(text, select) => setPrefill({ text, bump: Date.now(), select })}
      onPrefillConsumed={() => setPrefill(null)}
      galleryOffered={galleryOffered}
      onShowUseCase={available ? showFor : null}
      codingModeEnabled={codingModeEnabled}
      onHoldUseCaseStart={onHoldUseCaseStart}
    />
  );
}

const arriveFromSite = (search = LINK) => {
  window.history.replaceState(null, '', `/${search}`);
  captureConsoleHandoff();
  captureSignupWelcome();
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  __resetDraftsForTests();
  trackComposerReady.mockClear();
  setEntryAttribution.mockClear();
  trackSignupLanded.mockClear();
  resetOnboarding();
});

describe('HomeView website handoff', () => {
  it('selects the use case, opens the gallery on it with the start, and sends nothing', async () => {
    arriveFromSite();
    const onSend = vi.fn(async () => true);
    const showFor = vi.fn();
    render(<Home onSend={onSend} showFor={showFor} />);

    expect(await screen.findByRole('button', REMOVE_SLIDES)).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('');
    await waitFor(() => expect(showFor).toHaveBeenCalledTimes(1));
    expect(showFor).toHaveBeenCalledWith('slides', { start: 'make' });
    await new Promise((r) => setTimeout(r, 50));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('records the arrival once, with where the visitor came from, and keeps it for the first task', async () => {
    arriveFromSite();
    render(<Home showFor={vi.fn()} />);
    await screen.findByRole('button', REMOVE_SLIDES);

    expect(trackComposerReady).toHaveBeenCalledTimes(1);
    expect(trackComposerReady).toHaveBeenCalledWith('site', null, false, null, { arrival: ARRIVAL });
    expect(setEntryAttribution).toHaveBeenCalledWith('site', null, null, ARRIVAL);
  });

  it('sends the person\'s request under the use case when they press Send', async () => {
    arriveFromSite();
    const onSend = vi.fn(async () => true);
    render(<Home onSend={onSend} showFor={vi.fn()} />);
    await screen.findByRole('button', REMOVE_SLIDES);

    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox'), 'A deck about our plan{Enter}');
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][1].taskMode).toMatchObject({ task_mode: 'slides' });
  });

  it('opens the gallery once its list has loaded', async () => {
    arriveFromSite('?from=site&usecase=slides&start=improve');
    const showFor = vi.fn();
    const { rerender } = render(<Home showFor={showFor} available={false} />);
    await screen.findByRole('button', REMOVE_SLIDES);
    await new Promise((r) => setTimeout(r, 20));
    expect(showFor).not.toHaveBeenCalled();

    rerender(<Home showFor={showFor} available />);
    await waitFor(() => expect(showFor).toHaveBeenCalledWith('slides', { start: 'improve' }));
    rerender(<Home showFor={showFor} available={false} />);
    rerender(<Home showFor={showFor} available />);
    expect(showFor).toHaveBeenCalledTimes(1);
  });

  it('does not open the gallery late on a use case the person already left', async () => {
    arriveFromSite();
    const showFor = vi.fn();
    const { rerender } = render(<Home showFor={showFor} available={false} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', REMOVE_SLIDES));

    rerender(<Home showFor={showFor} available />);
    await new Promise((r) => setTimeout(r, 20));
    expect(showFor).not.toHaveBeenCalled();
  });

  it('on a phone, where the gallery is not offered, selects the use case and opens no gallery', async () => {
    arriveFromSite();
    const showFor = vi.fn();
    render(<Home showFor={showFor} galleryOffered={false} />);

    expect(await screen.findByRole('button', REMOVE_SLIDES)).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('');
    await new Promise((r) => setTimeout(r, 20));
    expect(showFor).not.toHaveBeenCalled();
    expect(trackComposerReady).toHaveBeenCalledWith('site', null, false, null, { arrival: ARRIVAL });
  });

  it('is normal Home on the next visit: a reload shows the use case buttons and records nothing', async () => {
    arriveFromSite();
    const first = render(<Home showFor={vi.fn()} />);
    await screen.findByRole('button', REMOVE_SLIDES);
    first.unmount();
    trackComposerReady.mockClear();

    // The reload: the address bar no longer carries the link.
    expect(window.location.search).toBe('');
    captureConsoleHandoff();
    const showFor = vi.fn();
    render(<Home showFor={showFor} />);
    expect(await screen.findByRole('button', { name: 'Create slides' })).toBeInTheDocument();
    expect(screen.queryByRole('button', REMOVE_SLIDES)).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(showFor).not.toHaveBeenCalled();
    expect(trackComposerReady).not.toHaveBeenCalled();
  });

  it('applies once under StrictMode, which runs mount effects twice', async () => {
    arriveFromSite();
    const showFor = vi.fn();
    render(<StrictMode><Home showFor={showFor} /></StrictMode>);
    await screen.findByRole('button', REMOVE_SLIDES);
    await waitFor(() => expect(showFor).toHaveBeenCalled());
    expect(showFor).toHaveBeenCalledTimes(1);
    expect(trackComposerReady).toHaveBeenCalledTimes(1);
  });

  it('is normal Home for a use case it does not know', async () => {
    arriveFromSite('?from=site&usecase=podcasts&start=make&campaign=pres-q4');
    const showFor = vi.fn();
    render(<Home showFor={showFor} />);
    expect(await screen.findByRole('button', { name: 'Create slides' })).toBeInTheDocument();
    expect(screen.queryByRole('button', REMOVE_SLIDES)).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(showFor).not.toHaveBeenCalled();
    expect(trackComposerReady).not.toHaveBeenCalled();
    expect(setEntryAttribution).not.toHaveBeenCalled();
  });

  it('opens with no start for a start it does not know, and drops it from the record', async () => {
    arriveFromSite('?from=site&usecase=slides&start=<b>hi</b>&campaign=pres-q4');
    const showFor = vi.fn();
    render(<Home showFor={showFor} />);
    await screen.findByRole('button', REMOVE_SLIDES);
    await waitFor(() => expect(showFor).toHaveBeenCalledWith('slides', { start: null }));
    expect(trackComposerReady).toHaveBeenCalledWith('site', null, false, null, {
      arrival: { useCase: 'slides', start: null, landing: null, campaign: 'pres-q4', content: null, via: 'link' },
    });
    expect(document.body.innerHTML).not.toContain('<b>hi</b>');
  });

  it('greets a brand-new account as a web sign-up and still opens the use case', async () => {
    arriveFromSite(`?welcome=1&${LINK.slice(1)}`);
    render(<Home showFor={vi.fn()} />);
    expect(await screen.findByRole('button', REMOVE_SLIDES)).toBeInTheDocument();
    expect(trackSignupLanded).toHaveBeenCalledWith('web');
  });

  it('clears an example left unsent from an earlier visit, and keeps the person\'s own draft', async () => {
    setDraft('new', findSample('games', 'classic-snake-game').sample.prompt);
    arriveFromSite();
    const first = render(<Home showFor={vi.fn()} />);
    await screen.findByRole('button', REMOVE_SLIDES);
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
    first.unmount();

    window.sessionStorage.clear();
    setDraft('new', 'My own notes');
    arriveFromSite();
    render(<Home showFor={vi.fn()} />);
    await screen.findByRole('button', REMOVE_SLIDES);
    expect(screen.getByRole('textbox')).toHaveValue('My own notes');
  });

  it('records the arrival but selects nothing in Code Mode', async () => {
    arriveFromSite();
    const showFor = vi.fn();
    render(<Home showFor={showFor} codingModeEnabled />);
    await waitFor(() => expect(trackComposerReady).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', REMOVE_SLIDES)).not.toBeInTheDocument();
    expect(showFor).not.toHaveBeenCalled();
  });

  it('leaves a console link exactly as before', async () => {
    window.history.replaceState(null, '', '/?from=console&mode=games&sample=classic-snake-game');
    captureConsoleHandoff();
    const showFor = vi.fn();
    render(<Home showFor={showFor} />);
    expect(await screen.findByDisplayValue(findSample('games', 'classic-snake-game').sample.prompt)).toBeInTheDocument();
    expect(trackComposerReady).toHaveBeenCalledWith('console', 'classic-snake-game', true, null);
    expect(setEntryAttribution).toHaveBeenCalledWith('console', 'classic-snake-game', null);
    expect(showFor).not.toHaveBeenCalled();
  });
});

describe('HomeView website arrival behind the provider panel', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('records a blocked arrival with where the visitor came from, then opens the use case without a second record', async () => {
    vi.useFakeTimers();
    arriveFromSite();
    const showFor = vi.fn();
    const { rerender } = render(<Home showFor={showFor} configReady={false} />);
    await act(async () => { vi.advanceTimersByTime(5100); });
    expect(trackComposerReady).toHaveBeenCalledTimes(1);
    expect(trackComposerReady).toHaveBeenCalledWith('site', null, false, null, { blocked: true, arrival: ARRIVAL });
    expect(setEntryAttribution).not.toHaveBeenCalled();
    vi.useRealTimers();

    rerender(<Home showFor={showFor} configReady />);
    expect(await screen.findByRole('button', REMOVE_SLIDES)).toBeInTheDocument();
    await waitFor(() => expect(showFor).toHaveBeenCalledWith('slides', { start: 'make' }));
    expect(trackComposerReady).toHaveBeenCalledTimes(1);
    expect(setEntryAttribution).toHaveBeenCalledWith('site', null, null, ARRIVAL);
  });
});

describe('HomeView website arrival on an example', () => {
  const REMOVE_REPORTS = { name: 'Remove Reports mode' };
  const HINT = /ready to run/;
  const { sample, heading } = findArrival('reports', 'automate');
  const REPORT_LINK = '?from=site&usecase=reports&start=automate&campaign=c1';

  it('places the example ready to run, opens the gallery on it, and sends nothing until Send', async () => {
    arriveFromSite(REPORT_LINK);
    const onSend = vi.fn(async () => true);
    const showFor = vi.fn();
    render(<Home onSend={onSend} showFor={showFor} />);

    expect(await screen.findByDisplayValue(sample.prompt)).toBeInTheDocument();
    expect(screen.getByRole('button', REMOVE_REPORTS)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.getByText(HINT)).toBeInTheDocument();
    await waitFor(() => expect(showFor).toHaveBeenCalledWith('reports', { start: 'automate', sample }));
    expect(trackComposerReady).toHaveBeenCalledWith('site', 'a-report-that-updates-itself', true, null, {
      arrival: expect.objectContaining({ useCase: 'reports', start: 'automate', campaign: 'c1' }),
    });
    expect(onSend).not.toHaveBeenCalled();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0]).toBe(sample.prompt);
  });

  it("keeps the person's own text and opens the example beside it", async () => {
    setDraft('new', 'My own notes');
    arriveFromSite(REPORT_LINK);
    const showFor = vi.fn();
    render(<Home showFor={showFor} />);
    await screen.findByRole('button', REMOVE_REPORTS);
    await waitFor(() => expect(showFor).toHaveBeenCalledWith('reports', { start: 'automate', sample }));
    expect(screen.getByRole('textbox')).toHaveValue('My own notes');
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    expect(setEntryAttribution).toHaveBeenCalledWith('site', null, null, expect.anything());
  });

  it('is ready to run even when the gallery has not loaded, or is not offered', async () => {
    arriveFromSite(REPORT_LINK);
    const first = render(<Home showFor={vi.fn()} available={false} />);
    expect(await screen.findByDisplayValue(sample.prompt)).toBeInTheDocument();
    first.unmount();

    __resetDraftsForTests();
    arriveFromSite(REPORT_LINK);
    render(<Home showFor={vi.fn()} available={false} galleryOffered={false} />);
    expect(await screen.findByDisplayValue(sample.prompt)).toBeInTheDocument();
  });

  describe('on a phone', () => {
    const width = window.innerWidth;
    const picture = () => screen.queryByTestId('arrival-example');
    const listed = () => screen.queryByRole('button', { name: /Find out why sales fell/ });
    beforeEach(() => { window.innerWidth = 390; });
    afterEach(() => { window.innerWidth = width; });

    it('shows the picture of the example it placed, not a list, until Reports is picked by hand', async () => {
      arriveFromSite(REPORT_LINK);
      const onHoldUseCaseStart = vi.fn();
      render(<Home showFor={vi.fn()} available={false} galleryOffered={false} onHoldUseCaseStart={onHoldUseCaseStart} />);
      const user = userEvent.setup();
      expect(await screen.findByDisplayValue(sample.prompt)).toBeInTheDocument();
      expect(picture()).toBeInTheDocument();
      expect(listed()).toBeNull();
      // Its start is the example itself, not one to choose on Home.
      expect(onHoldUseCaseStart).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', REMOVE_REPORTS));
      await user.click(await screen.findByRole('button', { name: /All actions/i }));
      await user.click(await screen.findByRole('button', { name: 'Reports' }));
      expect(await screen.findByRole('button', { name: /Find out why sales fell/ })).toBeInTheDocument();
      expect(picture()).toBeNull();
    });

    it("lists the examples, with no picture, when the person's own text stayed in the box", async () => {
      setDraft('new', 'My own notes');
      arriveFromSite(REPORT_LINK);
      render(<Home showFor={vi.fn()} available={false} galleryOffered={false} />);
      await screen.findByRole('button', REMOVE_REPORTS);
      expect(listed()).toBeInTheDocument();
      expect(picture()).toBeNull();
    });

    it('leaves the picture to the gallery where that is offered', async () => {
      arriveFromSite(REPORT_LINK);
      render(<Home showFor={vi.fn()} />);
      expect(await screen.findByDisplayValue(sample.prompt)).toBeInTheDocument();
      expect(picture()).toBeNull();
    });
  });

  it('on a wide window without the gallery, lists the examples and shows no picture', async () => {
    arriveFromSite(REPORT_LINK);
    render(<Home showFor={vi.fn()} available={false} galleryOffered={false} />);
    expect(await screen.findByDisplayValue(sample.prompt)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Find out why sales fell/ })).toBeInTheDocument();
    expect(screen.queryByTestId('arrival-example')).toBeNull();
  });

  it('goes back to a normal Home once its use case leaves the box', async () => {
    arriveFromSite(REPORT_LINK);
    render(<Home showFor={vi.fn()} />);
    await userEvent.setup().click(await screen.findByRole('button', REMOVE_REPORTS));
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: heading })).not.toBeInTheDocument();
  });

  it('opens Reports with nothing placed for a start it does not have', async () => {
    arriveFromSite('?from=site&usecase=reports&start=nope');
    const showFor = vi.fn();
    render(<Home showFor={showFor} />);
    await screen.findByRole('button', REMOVE_REPORTS);
    await waitFor(() => expect(showFor).toHaveBeenCalledWith('reports', { start: null }));
    expect(screen.getByRole('textbox')).toHaveValue('');
  });
});
