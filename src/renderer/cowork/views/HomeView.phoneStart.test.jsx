// On a phone the Use Case Gallery is not shown, so a start that arrived
// picked is offered on Home itself, above the box.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode, useEffect, useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import HomeView from './HomeView';
import { useHomeGallery } from '../components/gallery/useHomeGallery';
import { homeGalleryInputs, homeGalleryProps } from '../components/gallery/homeGalleryWiring';
import { __resetDraftsForTests } from '../lib/draftStore';
import { captureConsoleHandoff } from '../lib/consoleHandoff';
import { useBreakpoint } from '../hooks/useBreakpoint';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => []) };
});
const { trackUseCaseStartPicked } = vi.hoisted(() => ({ trackUseCaseStartPicked: vi.fn() }));
vi.mock('../lib/analytics', async (importOriginal) => ({ ...(await importOriginal()), trackUseCaseStartPicked }));

const MAKE = "What's your presentation about? Paste notes or attach a document";
const IMPROVE = 'What should change? For example: a cleaner design, cut it to 10 slides, add speaker notes';
const IMPROVE_ARRIVAL = 'improve';
const MAKE_ARRIVAL = 'make';
const FALLBACK = 'Deck not on this phone? Describe it instead';

const baseProps = () => ({
  onSend: vi.fn(async () => true),
  activeTasks: [],
  onSelectTask: vi.fn(),
  onClearActive: vi.fn(),
  project: { name: 'general' },
  projects: [{ name: 'general' }],
  models: [],
  onProjectChange: vi.fn(),
  onModelChange: vi.fn(),
  configReady: true,
  serverOnline: true,
  skipIntro: true,
  onUseCaseCleared: vi.fn(),
  onAttachFiles: vi.fn(),
});

// A website link to Cowork Web, captured as the app captures it at load.
const arriveFromSite = (start) => {
  window.history.replaceState(null, '', `/?from=site&usecase=slides&start=${start}&landing=slides&campaign=c1`);
  captureConsoleHandoff();
};

/* Home as the app wires it on a phone: no gallery (not offered), so the
   gallery's state only holds the use case and its start. */
function PhoneHome({ props, arrival = null }) {
  const [arrived] = useState(() => {
    if (arrival) arriveFromSite(arrival);
    return true;
  });
  const gallery = useHomeGallery({ onHome: arrived, tasks: [], tasksStatus: 'ready', consoleUrl: 'https://console.example.test', offered: false });
  const [prefill, setPrefill] = useState(null);
  return (
    <HomeView
      {...props}
      prefill={prefill}
      onPrefill={(text, select) => setPrefill({ text, bump: Date.now(), select })}
      onPrefillConsumed={() => setPrefill(null)}
      galleryOffered={false}
      onShowUseCase={null}
      onHoldUseCaseStart={gallery.showFor}
      onReleaseUseCaseStart={gallery.releaseStart}
      onUseCaseCleared={gallery.resetPlace}
      useCaseStartMode={gallery.place.mode}
      useCaseStart={gallery.pickedStart}
      onPickUseCaseStart={gallery.pickStart}
    />
  );
}

const setWidth = (width) => {
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event('resize'));
  });
};
const startsGroup = () => screen.queryByRole('radiogroup', { name: 'How do you want to start?' });
const startsAboveBox = (placeholder) => {
  const textarea = screen.getByPlaceholderText(placeholder);
  return Boolean(startsGroup().compareDocumentPosition(textarea) & Node.DOCUMENT_POSITION_FOLLOWING);
};

let width;
beforeEach(() => {
  width = window.innerWidth;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  __resetDraftsForTests();
  trackUseCaseStartPicked.mockClear();
  setWidth(390);
});
afterEach(() => setWidth(width));

describe('Home on a phone, arriving with a start', () => {
  it('shows the three starts above the box, the arrival\'s picked, with Slides in the box and nothing sent', () => {
    const props = baseProps();
    render(<PhoneHome props={props} arrival={IMPROVE_ARRIVAL} />);
    const group = startsGroup();
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    expect(within(group).getByRole('radio', { name: /Improve my deck/ })).toHaveAttribute('aria-checked', 'true');
    expect(startsAboveBox(IMPROVE)).toBe(true);
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
    expect(within(screen.getByTestId('start-attach')).getByText('Attach your deck')).toBeInTheDocument();
    // The starts stand in for the sample prompts here.
    expect(screen.queryByText('Sample prompts')).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
    expect(trackUseCaseStartPicked).toHaveBeenCalledWith('slides', 'improve', { fromLink: true, where: 'home' });
  });

  it('offers only the phone\'s way out on Improve my deck, not the desktop line', () => {
    render(<PhoneHome props={baseProps()} arrival={IMPROVE_ARRIVAL} />);
    expect(screen.getByRole('button', { name: FALLBACK })).toBeInTheDocument();
    expect(screen.queryByText(/No deck to hand\?/)).toBeNull();
  });

  it('drops "Describe it instead" once a file is attached to the box', () => {
    const props = baseProps();
    const view = render(<PhoneHome props={props} arrival={IMPROVE_ARRIVAL} />);
    expect(screen.getByRole('button', { name: FALLBACK })).toBeInTheDocument();
    view.rerender(<PhoneHome props={{ ...props, attachments: [{ id: 'a1', name: 'q3.pptx', kind: 'file' }] }} arrival={IMPROVE_ARRIVAL} />);
    expect(screen.queryByRole('button', { name: FALLBACK })).toBeNull();
    expect(screen.getByRole('radiogroup')).toBeInTheDocument();
  });

  it('"Describe it instead" switches to Make a new deck with the box focused', async () => {
    const props = baseProps();
    render(<PhoneHome props={props} arrival={IMPROVE_ARRIVAL} />);
    await userEvent.setup().click(screen.getByRole('button', { name: FALLBACK }));
    expect(within(startsGroup()).getByRole('radio', { name: /Make a new deck/ })).toHaveAttribute('aria-checked', 'true');
    const box = screen.getByPlaceholderText(MAKE);
    expect(document.activeElement).toBe(box);
    expect(screen.queryByTestId('start-attach')).toBeNull();
    expect(screen.queryByRole('button', { name: FALLBACK })).toBeNull();
    expect(trackUseCaseStartPicked).toHaveBeenLastCalledWith('slides', 'make', { fromLink: false, where: 'home' });
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('names the arrival\'s start in Home\'s heading, above the starts, and follows a switch', async () => {
    render(<PhoneHome props={baseProps()} arrival={IMPROVE_ARRIVAL} />);
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent("Let's improve your deck");
    expect(Boolean(heading.compareDocumentPosition(startsGroup()) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    await userEvent.setup().click(within(startsGroup()).getByRole('radio', { name: /Make a new deck/ }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Let's make your presentation");
  });

  it('on a fresh load types the arrival\'s heading, never the greeting, once', async () => {
    const HEADING = "Let's improve your deck";
    const seen = [];
    const record = () => {
      const text = document.querySelector('h1')?.textContent ?? '';
      if (seen[seen.length - 1] !== text) seen.push(text);
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    try {
      render(<StrictMode><PhoneHome props={{ ...baseProps(), skipIntro: false }} arrival={IMPROVE_ARRIVAL} /></StrictMode>);
      await waitFor(() => expect(startsGroup()).not.toBeNull(), { timeout: 8000 });
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(HEADING);
      record();
    } finally {
      observer.disconnect();
    }
    const shown = seen.filter(Boolean);
    expect(shown.some((text) => text.startsWith("Let's k"))).toBe(false);
    expect(shown.every((text) => HEADING.startsWith(text))).toBe(true);
    expect(shown.every((text, i) => i === 0 || text.length > shown[i - 1].length)).toBe(true);
    expect(shown[shown.length - 1]).toBe(HEADING);
  }, 15000);

  it('switches start when another is picked', async () => {
    render(<PhoneHome props={baseProps()} arrival={MAKE_ARRIVAL} />);
    expect(screen.queryByRole('button', { name: FALLBACK })).toBeNull();
    await userEvent.setup().click(within(startsGroup()).getByRole('radio', { name: /Turn a document into slides/ }));
    expect(within(screen.getByTestId('start-attach')).getByText('Attach your document')).toBeInTheDocument();
  });

  it('shows once: gone after a send, and Home is normal again', async () => {
    const props = baseProps();
    render(<PhoneHome props={props} arrival={MAKE_ARRIVAL} />);
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText(MAKE), 'A talk on our Q3 results{Enter}');
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(startsGroup()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Task types' })).getByRole('button', { name: 'Create slides' })).toBeVisible();
  });

  it('is normal Home on the next visit', () => {
    const { unmount } = render(<PhoneHome props={baseProps()} arrival={IMPROVE_ARRIVAL} />);
    expect(startsGroup()).not.toBeNull();
    unmount();
    render(<PhoneHome props={baseProps()} />);
    expect(startsGroup()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Task types' })).getByRole('button', { name: 'Create slides' })).toBeVisible();
  });

  it('opens Slides with no starts for a link without a start', () => {
    window.history.replaceState(null, '', '/?from=site&usecase=slides');
    captureConsoleHandoff();
    render(<PhoneHome props={baseProps()} />);
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
    expect(startsGroup()).toBeNull();
  });

  it('goes with Slides when the person takes it out of the box', async () => {
    render(<PhoneHome props={baseProps()} arrival={IMPROVE_ARRIVAL} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remove Slides mode' }));
    expect(startsGroup()).toBeNull();
    expect(screen.queryByTestId('start-attach')).toBeNull();
  });

  it('shows the regular action grid without start options when there is no arrival', () => {
    render(<PhoneHome props={baseProps()} />);
    expect(startsGroup()).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Task types' })).getByRole('button', { name: 'Create slides' })).toBeVisible();
    expect(screen.queryByText('Sample prompts')).toBeNull();
  });

  it('leaves desktop as it is: no starts on Home there', () => {
    setWidth(1280);
    render(<PhoneHome props={baseProps()} arrival={IMPROVE_ARRIVAL} />);
    expect(startsGroup()).toBeNull();
    expect(screen.queryByRole('button', { name: FALLBACK })).toBeNull();
    // The start is not held for Home either: the box keeps the use case's own placeholder.
    expect(screen.queryByPlaceholderText(IMPROVE)).toBeNull();
  });

  it('on desktop a start picked in the gallery sets up the box but adds no starts to Home', () => {
    setWidth(1280);
    const props = { ...baseProps(), onPickUseCaseStart: vi.fn() };
    const view = render(<HomeView {...props} />);
    view.rerender(<HomeView {...props} useCaseStartMode="slides" useCaseStart="improve" />);
    expect(screen.getByPlaceholderText(IMPROVE)).toBeInTheDocument();
    expect(startsGroup()).toBeNull();
    expect(screen.queryByRole('button', { name: FALLBACK })).toBeNull();
  });
});

/* The app keeps the gallery's state above Home: Home is left for a task and
   opened again, and is rebuilt when the window crosses the phone width
   (AppShell swaps MobileShell in or out), while the held start lives on. */
function AppLike({ props, arrival = null, onHandle }) {
  const [arrived] = useState(() => {
    if (arrival) arriveFromSite(arrival);
    return true;
  });
  const [prefill, setPrefill] = useState(null);
  const [onHome, setOnHome] = useState(true);
  const { isMobile } = useBreakpoint();
  const gallery = useHomeGallery({
    ...homeGalleryInputs({ route: arrived && onHome ? 'home' : 'task', workspaceMode: 'cowork', isMobile }),
    tasks: [], tasksStatus: 'ready', consoleUrl: 'https://console.example.test', offered: false,
  });
  useEffect(() => { onHandle?.({ setOnHome, gallery }); }, [onHandle, gallery]);
  if (!onHome) return <div>task</div>;
  return (
    <HomeView
      key={isMobile ? 'phone' : 'wide'}
      {...props}
      {...homeGalleryProps(gallery)}
      prefill={prefill}
      onPrefill={(text, select) => setPrefill({ text, bump: Date.now(), select })}
      onPrefillConsumed={() => setPrefill(null)}
      galleryOffered={false}
      onHoldUseCaseStart={gallery.showFor}
      onPickUseCaseStart={gallery.pickStart}
    />
  );
}

// The arrival's start and its use case are gone: the box is plain again.
const expectPlainHome = () => {
  expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
  expect(startsGroup()).toBeNull();
  expect(screen.queryByTestId('start-attach')).toBeNull();
  expect(screen.queryByRole('button', { name: FALLBACK })).toBeNull();
  expect(screen.queryByPlaceholderText(IMPROVE)).toBeNull();
};

describe('Home on a phone, the start used up', () => {
  it('does not bring the arrival\'s start back on a later Home, after a send', async () => {
    const props = baseProps();
    let handle;
    render(<AppLike props={props} arrival={IMPROVE_ARRIVAL} onHandle={(h) => { handle = h; }} />);
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText(IMPROVE), 'Cut it to 10 slides{Enter}');
    expect(props.onSend).toHaveBeenCalledTimes(1);
    act(() => handle.setOnHome(false));
    act(() => handle.setOnHome(true));
    expectPlainHome();
  });

  it('a phone start widened past the phone width leaves neither Slides nor the start, in the box or the gallery', () => {
    let handle;
    render(<AppLike props={baseProps()} arrival={MAKE_ARRIVAL} onHandle={(h) => { handle = h; }} />);
    expect(within(startsGroup()).getByRole('radio', { name: /Make a new deck/ })).toHaveAttribute('aria-checked', 'true');
    expect(handle.gallery.place.mode).toBe('slides');
    expect(handle.gallery.pickedStart).toBe('make');

    setWidth(800);
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    expect(startsGroup()).toBeNull();
    expect(handle.gallery.place.mode).toBeNull();
    expect(handle.gallery.pickedStart).toBeNull();
  });

  it('does not bring it back after Home is rebuilt across the phone width', () => {
    render(<AppLike props={baseProps()} arrival={IMPROVE_ARRIVAL} />);
    expect(startsGroup()).not.toBeNull();
    setWidth(800);
    setWidth(390);
    expectPlainHome();
  });
});
