// A start picked for a use case (the gallery's "How do you want to start?")
// sets up Home's box: the use case selected, the start's placeholder, and an
// attach area first for a start that begins from the person's file. Nothing
// is sent.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode, useEffect, useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import HomeView from './HomeView';
import GalleryColumn from '../components/gallery/GalleryColumn';
import { useHomeGallery } from '../components/gallery/useHomeGallery';
import { homeGalleryInputs, homeGalleryProps } from '../components/gallery/homeGalleryWiring';
import { GALLERY_OPEN_KEY, releasesUseCase } from '../components/gallery/galleryRules';
import { GALLERY_MANIFEST_TIMEOUT_MS } from '../components/gallery/galleryManifest';
import { __resetDraftsForTests, getDraft } from '../lib/draftStore';
import { TASK_MODES } from '../components/taskmodes/taskModes';
import { useFirstRun } from '../lib/firstRun';
import { captureConsoleHandoff, sampleId, siteLinkWaiting } from '../lib/consoleHandoff';
import { changeLocale } from '../../lib/i18n';

const { trackUseCaseStartPicked, trackGalleryShown } = vi.hoisted(() => ({ trackUseCaseStartPicked: vi.fn(), trackGalleryShown: vi.fn() }));
vi.mock('../lib/analytics', async (importOriginal) => ({ ...(await importOriginal()), trackUseCaseStartPicked, trackGalleryShown }));

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => []) };
});

const slides = TASK_MODES.find((m) => m.id === 'slides');
const MAKE = "What's your presentation about? Paste notes or attach a document";
const IMPROVE = 'What should change? For example: a cleaner design, cut it to 10 slides, add speaker notes';
const DOCUMENT = 'Paste your document here or attach it, and say who the talk is for';

const baseProps = () => ({
  onSend: vi.fn(async () => {}),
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
  onPrefill: vi.fn(),
  onShowUseCase: vi.fn(),
  onUseCaseCleared: vi.fn(),
  onAttachFiles: vi.fn(),
});

const renderHome = (overrides = {}) => {
  const props = { ...baseProps(), ...overrides };
  const view = render(<HomeView {...props} />);
  let current = props;
  return {
    ...props,
    unmount: view.unmount,
    rerender: (next) => {
      current = { ...current, ...next };
      view.rerender(<HomeView {...current} />);
    },
  };
};

const attachArea = () => screen.queryByTestId('start-attach');

beforeEach(() => {
  window.localStorage.clear();
  __resetDraftsForTests();
});

describe('HomeView with a use case start', () => {
  it('a picked start selects the use case in the box and gives it the start\'s placeholder', () => {
    const home = renderHome();
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'make' });
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(MAKE)).toBeInTheDocument();
    expect(attachArea()).toBeNull();
    expect(home.onSend).not.toHaveBeenCalled();
  });

  it('the heading names the start only while it is in the box', async () => {
    const home = renderHome();
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'make' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Let's make your presentation");
    // Taken out of the box, even before the gallery lets go of it.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remove Slides mode' }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Let's knock something off your list");
  });

  it('a start picked during the intro does not change the words being typed, and shows once it is over', async () => {
    const GREETING = "Let's knock something off your list";
    const seen = [];
    const record = () => {
      const text = document.querySelector('h1')?.textContent ?? '';
      if (seen[seen.length - 1] !== text) seen.push(text);
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    try {
      const home = renderHome({ skipIntro: false });
      await waitFor(() => expect(document.querySelector('h1')?.textContent.length).toBeGreaterThan(3), { timeout: 8000 });
      home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'make' });
      await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Let's make your presentation"), { timeout: 8000 });
      record();
    } finally {
      observer.disconnect();
    }
    const typed = seen.filter((text) => text !== "Let's make your presentation");
    expect(typed.every((text) => GREETING.startsWith(text))).toBe(true);
    expect(typed).toContain(GREETING);
    expect(seen[seen.length - 1]).toBe("Let's make your presentation");
  }, 15000);

  it('Improve my deck puts an attach area for the deck first, and the file goes to the box\'s attachments', async () => {
    const home = renderHome();
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'improve' });
    expect(screen.getByPlaceholderText(IMPROVE)).toBeInTheDocument();
    const area = attachArea();
    expect(within(area).getByText('Attach your deck')).toBeInTheDocument();
    expect(within(area).getByText('PowerPoint or PDF')).toBeInTheDocument();
    expect(area.textContent).not.toMatch(/Google/);
    const input = screen.getByTestId('start-attach-input');
    expect(input.getAttribute('accept')).toBe('.pptx,.pdf');
    // It sits inside the box, above the text.
    const textarea = screen.getByPlaceholderText(IMPROVE);
    expect(area.compareDocumentPosition(textarea) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const file = new File(['deck'], 'q3.pptx');
    await userEvent.setup().upload(input, file);
    expect(home.onAttachFiles).toHaveBeenCalledTimes(1);
    expect(home.onAttachFiles.mock.calls[0][0][0]).toBe(file);
    expect(home.onSend).not.toHaveBeenCalled();
  });

  it('a file chosen in the attach area leaves the cursor in the box, ready to type', async () => {
    const home = renderHome();
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'improve' });
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'Choose file' }).focus();
    await user.upload(screen.getByTestId('start-attach-input'), new File(['deck'], 'q3.pptx'));
    expect(document.activeElement).toBe(screen.getByPlaceholderText(IMPROVE));
  });

  it('Turn a document into slides asks for the document, Word included', () => {
    const home = renderHome();
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'document' });
    expect(screen.getByPlaceholderText(DOCUMENT)).toBeInTheDocument();
    expect(within(attachArea()).getByText('Attach your document')).toBeInTheDocument();
    expect(within(attachArea()).getByText('Word, PDF or text, or paste it into the box')).toBeInTheDocument();
    expect(screen.getByTestId('start-attach-input').getAttribute('accept')).toBe('.docx,.pdf,.txt,.md,.rtf');
  });

  it('switching start changes the box to match', () => {
    const home = renderHome();
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'improve' });
    expect(attachArea()).not.toBeNull();
    home.rerender({ useCaseStart: 'make' });
    expect(screen.getByPlaceholderText(MAKE)).toBeInTheDocument();
    expect(attachArea()).toBeNull();
  });

  it('stops asking for a file once one is attached', () => {
    const home = renderHome();
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'improve' });
    home.rerender({ attachments: [{ id: 'a1', name: 'q3.pptx', kind: 'file' }] });
    expect(attachArea()).toBeNull();
    expect(screen.getByPlaceholderText(IMPROVE)).toBeInTheDocument();
  });

  it('keeps the start\'s words out of the box once the use case is taken out of it', async () => {
    const home = renderHome();
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'improve' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remove Slides mode' }));
    expect(home.onUseCaseCleared).toHaveBeenCalledTimes(1);
    expect(screen.queryByPlaceholderText(IMPROVE)).toBeNull();
    expect(attachArea()).toBeNull();
  });

  it('does not bring back a start left from before when Home opens again', () => {
    renderHome({ useCaseStartMode: 'slides', useCaseStart: 'improve' });
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    expect(attachArea()).toBeNull();
    expect(screen.queryByPlaceholderText(IMPROVE)).toBeNull();
  });

  it('lets the gallery go of the start when the box moves on to another mode, such as Your work', () => {
    const onReleaseUseCaseStart = vi.fn();
    const home = renderHome({ onReleaseUseCaseStart });
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'improve' });
    expect(onReleaseUseCaseStart).not.toHaveBeenCalled();
    home.rerender({ ownWorkRequest: 1 });
    expect(screen.queryByPlaceholderText(IMPROVE)).toBeNull();
    expect(onReleaseUseCaseStart).toHaveBeenCalled();
  });

  it('tells the gallery to let go of the box\'s use case when Coding Mode or the featured examples take its place', async () => {
    for (const next of [{ codingModeEnabled: true }, { examplesRequest: 1 }]) {
      const onUseCaseCleared = vi.fn();
      const home = renderHome({ onUseCaseCleared });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Create slides' }));
      expect(onUseCaseCleared).not.toHaveBeenCalled();
      home.rerender(next);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull());
      expect(onUseCaseCleared).toHaveBeenCalled();
      home.unmount();
    }
  });

  it('moves the gallery to the use case a console link\'s example puts in the box, without opening it', async () => {
    captureConsoleHandoff({ search: '?from=console&mode=games&sample=classic-snake-game', pathname: '/', hash: '' });
    const onUseCaseSelected = vi.fn();
    const onShowUseCase = vi.fn();
    renderHome({ onUseCaseSelected, onShowUseCase });
    await waitFor(() => expect(onUseCaseSelected).toHaveBeenCalledWith('games'));
    expect(onShowUseCase).not.toHaveBeenCalled();
  });

  it('ignores a start the use case does not have', () => {
    const home = renderHome();
    home.rerender({ useCaseStartMode: 'slides', useCaseStart: 'unknown' });
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    home.rerender({ useCaseStartMode: 'spreadsheet', useCaseStart: 'make' });
    expect(screen.queryByRole('button', { name: /Remove .* mode/ })).toBeNull();
  });
});

/* Home and the gallery wired as the app wires them. */
const LIST = {
  version: 1,
  sections: [{ category: 'Presentations', line: '', ids: ['turn-a-report-into-a-presentation'] }],
  startHere: [],
  entries: [{
    id: 'turn-a-report-into-a-presentation', mode: 'slides', title: 'Turn a report into a presentation', category: 'Presentations',
    thumbnail: '/gallery-examples/thumbs/r.webp', example: { src: '/gallery-examples/r.html' },
  }],
};

function HomeWithGallery({
  props, linkStart = null, onHandle = null, sendStaysOnHome = false, firstRun = false, holdForLink = false,
  tasksStatus: statusIn = null, realTasks = null,
}) {
  const [tasks, setTasks] = useState(realTasks ?? []);
  // Given a task list status, the first visit is read from it as the app does.
  const realFirst = useFirstRun({ tasks, tasksStatus: statusIn ?? 'ready' });
  const [onHome, setOnHome] = useState(true);
  const [isMobile, setMobile] = useState(false);
  const gallery = useHomeGallery({
    ...homeGalleryInputs({ route: onHome ? 'home' : 'task', workspaceMode: 'cowork', isMobile }),
    tasks, tasksStatus: statusIn ?? 'ready', consoleUrl: 'https://console.example.test', offered: !isMobile,
    firstRun: statusIn ? realFirst : firstRun && tasks.length === 0, holdForLink,
  });
  const [clearRequest, setClearRequest] = useState(0);
  const [leaveRequest, setLeaveRequest] = useState(0);
  const [arrived, setArrived] = useState(false);
  const [prefill, setPrefill] = useState(null);
  const [ownWork, setOwnWork] = useState(0);
  if (linkStart && gallery.available && !arrived) {
    setArrived(true);
    gallery.showFor('slides', { start: linkStart });
  }
  useEffect(() => {
    onHandle?.({
      gallery,
      backHome: () => setOnHome(true),
      leaveHome: () => setOnHome(false),
      askOwnWork: () => setOwnWork((n) => n + 1),
      setMobile: (mobile) => setMobile(mobile),
    });
  }, [onHandle, gallery]);
  return (
    <>
      {onHome && (
        <HomeView
          // The app's shell wraps Home differently below the phone width, so
          // crossing it mounts a new Home, as the key does here.
          key={isMobile ? 'phone' : 'wide'}
          {...props}
          {...homeGalleryProps(gallery)}
          active
          onSend={async (...args) => {
            await props.onSend(...args);
            setTasks((list) => [...list, { id: `t${list.length}` }]);
            if (!sendStaysOnHome) setOnHome(false);
            return true;
          }}
          prefill={prefill}
          onPrefill={(text, select) => setPrefill({ text, bump: Date.now(), select })}
          onPrefillConsumed={() => setPrefill(null)}
          onHoldUseCaseStart={gallery.showFor}
          galleryPick={gallery.pick}
          onGalleryPickConsumed={gallery.clearPick}
          onGalleryPickHeld={gallery.holdPick}
          ownWorkRequest={ownWork}
          onOwnWorkRequestConsumed={() => setOwnWork(0)}
          useCaseClearRequest={clearRequest}
          useCaseLeaveRequest={leaveRequest}
        />
      )}
      {onHome && gallery.open && (
        <GalleryColumn
          manifest={gallery.manifest}
          onHide={(how) => {
            const untouched = releasesUseCase({ draft: getDraft('new'), attachmentCount: 0 });
            if (gallery.close(how, { untouched })) setLeaveRequest((n) => n + 1);
          }}
          onStart={gallery.start}
          place={gallery.place}
          onPlaceChange={gallery.setPlace}
          onClearMode={() => {
            gallery.clearMode();
            setClearRequest((n) => n + 1);
          }}
          pickedStart={gallery.pickedStart}
          onPickStart={gallery.pickStart}
          onPickUseCase={gallery.openUseCase}
        />
      )}
    </>
  );
}

describe('Home and the gallery with starts', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => LIST }))));
  afterEach(() => vi.unstubAllGlobals());

  it('picking Slides offers the starts beside Home, and a start sets up the box without sending', async () => {
    const props = baseProps();
    render(<HomeWithGallery props={props} />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create slides' })).toBeInTheDocument());
    // The list has to load before a use case opens the gallery.
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: 'Create slides' }));
    const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    expect(screen.getByPlaceholderText(slides.placeholder)).toBeInTheDocument();

    await user.click(within(group).getByRole('radio', { name: /Improve my deck/ }));
    expect(screen.getByPlaceholderText(IMPROVE)).toBeInTheDocument();
    expect(within(attachArea()).getByText('Attach your deck')).toBeInTheDocument();

    await user.click(within(group).getByRole('radio', { name: /Make a new deck/ }));
    expect(screen.getByPlaceholderText(MAKE)).toBeInTheDocument();
    expect(attachArea()).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('a link\'s start arrives picked, with Slides in the box', async () => {
    const props = baseProps();
    render(<HomeWithGallery props={props} linkStart="improve" />);
    const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    expect(within(group).getByRole('radio', { name: /Improve my deck/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(IMPROVE)).toBeInTheDocument();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('closing the gallery before typing lets Slides and its start go, as the gallery does today', async () => {
    const props = baseProps();
    render(<HomeWithGallery props={props} linkStart="improve" />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Hide the gallery' }));
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    expect(screen.queryByPlaceholderText(IMPROVE)).toBeNull();
    expect(attachArea()).toBeNull();
    expect(screen.getByRole('button', { name: 'Create slides' })).toBeInTheDocument();
  });

  it('closing the gallery after typing keeps Slides and the start', async () => {
    const props = baseProps();
    render(<HomeWithGallery props={props} linkStart="improve" />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText(IMPROVE), 'Cut it to 10 slides');
    await user.click(screen.getByRole('button', { name: 'Hide the gallery' }));
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
    expect(within(attachArea()).getByText('Attach your deck')).toBeInTheDocument();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('"Use cases" in the gallery takes Slides and its start out of the box', async () => {
    const props = baseProps();
    render(<HomeWithGallery props={props} linkStart="document" />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back to use cases' }));
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    expect(attachArea()).toBeNull();
  });

  it('after a send, the gallery opened from its button shows the list of use cases, as the box has none', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} linkStart="make" onHandle={(h) => { handle = h; }} />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText(MAKE), 'A deck on Q3{Enter}');
    await waitFor(() => expect(props.onSend).toHaveBeenCalledTimes(1));

    act(() => handle.backHome());
    act(() => handle.gallery.show('button'));
    const list = await screen.findByRole('region', { name: 'Use cases' });
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByTestId('use-case-header')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();

    await user.click(within(list).getByRole('button', { name: /^Slides/ }));
    const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    for (const radio of within(group).getAllByRole('radio')) expect(radio).toHaveAttribute('aria-checked', 'false');
    await user.click(within(group).getByRole('radio', { name: /Make a new deck/ }));
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(MAKE)).toBeInTheDocument();
    expect(props.onSend).toHaveBeenCalledTimes(1);
  });

  it('a use case still in the box opens the gallery on that use case, not the list', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => {});
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Build website' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Website' })).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText(TASK_MODES.find((m) => m.id === 'website').placeholder), 'A page for my bakery');
    await user.click(screen.getByRole('button', { name: 'Hide the gallery' }));
    expect(screen.getByRole('button', { name: 'Remove Website mode' })).toBeInTheDocument();

    act(() => handle.gallery.show('button'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Website' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Use cases' })).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('Slides left typed in the box goes with Home: back on Home, the gallery opens on the list', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} linkStart="make" onHandle={(h) => { handle = h; }} />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText(MAKE), 'A deck on Q3');
    await user.click(screen.getByRole('button', { name: 'Hide the gallery' }));
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();

    act(() => handle.leaveHome());
    act(() => handle.backHome());
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    act(() => handle.gallery.show('button'));
    expect(await screen.findByRole('region', { name: 'Use cases' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Slides' })).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('Website in the box does not come back with Home either, and neither does the gallery\'s', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => {});
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Build website' }));
    await user.type(screen.getByPlaceholderText(TASK_MODES.find((m) => m.id === 'website').placeholder), 'A page for my bakery');
    await user.click(screen.getByRole('button', { name: 'Hide the gallery' }));

    act(() => handle.leaveHome());
    act(() => handle.backHome());
    expect(screen.queryByRole('button', { name: 'Remove Website mode' })).toBeNull();
    act(() => handle.gallery.show('button'));
    expect(await screen.findByRole('region', { name: 'Use cases' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Website' })).toBeNull();
  });

  it('Slides in the box goes when the window crosses the phone width, and the gallery opens on the list', async () => {
    let handle;
    render(<HomeWithGallery props={baseProps()} linkStart="make" onHandle={(h) => { handle = h; }} />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText(MAKE), 'A deck on Q3');
    await user.click(screen.getAllByRole('button', { name: 'Hide the gallery' })[0]);
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();

    act(() => handle.setMobile(true));
    act(() => handle.setMobile(false));
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    act(() => handle.gallery.show('button'));
    expect(await screen.findByRole('region', { name: 'Use cases' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Slides' })).toBeNull();
  });

  it('a gallery left open on Slides comes back on the list after Home is left', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} linkStart="make" onHandle={(h) => { handle = h; }} />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    await userEvent.setup().type(screen.getByPlaceholderText(MAKE), 'A deck on Q3');

    act(() => handle.leaveHome());
    act(() => handle.backHome());
    act(() => handle.gallery.show('button'));
    expect(await screen.findByRole('region', { name: 'Use cases' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Slides' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to use cases' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
  });

  it('Your work taking Slides\' place in the box takes it out of the gallery too', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} linkStart="improve" onHandle={(h) => { handle = h; }} />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Hide the gallery' }));
    act(() => handle.gallery.showFor('slides', { start: 'improve' }));
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    act(() => handle.gallery.hide('button'));
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();

    act(() => handle.askOwnWork());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull());
    act(() => handle.gallery.show('button'));
    expect(await screen.findByRole('region', { name: 'Use cases' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Slides' })).toBeNull();
  });

  it('an example started from the list puts its use case in the gallery as well as the box', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
    await waitFor(() => expect(handle?.gallery.manifest).toBeTruthy());
    act(() => handle.gallery.show('button'));
    await screen.findByRole('region', { name: 'Use cases' });
    act(() => handle.gallery.start(handle.gallery.manifest.entries[0], false));
    expect(await screen.findByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();

    act(() => handle.gallery.show('button'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Slides' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Use cases' })).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('a console Your-work link taken after a list pick made during the intro takes Slides out of the gallery too', async () => {
    captureConsoleHandoff({ search: '?from=console&start=own-work', pathname: '/', hash: '' });
    const props = { ...baseProps(), skipIntro: false };
    let handle;
    render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
    await waitFor(() => expect(handle?.gallery.manifest).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Create slides' })).toBeNull();
    act(() => handle.gallery.openUseCase('slides'));
    expect(handle.gallery.place.mode).toBe('slides');

    expect(await screen.findByText('What should Cowork work on?', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    expect(handle.gallery.place.mode).toBeNull();
    expect(await screen.findByRole('region', { name: 'Use cases' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Slides' })).toBeNull();
  }, 15000);

  it('a console Your-work link taken after a list pick made while setup blocks Home takes Slides out of the gallery too', async () => {
    captureConsoleHandoff({ search: '?from=console&start=own-work', pathname: '/', hash: '' });
    const props = { ...baseProps(), configReady: false };
    let handle;
    const onHandle = (h) => { handle = h; };
    const view = render(<HomeWithGallery props={props} onHandle={onHandle} />);
    await waitFor(() => expect(handle?.gallery.manifest).toBeTruthy());
    act(() => handle.gallery.openUseCase('slides'));
    expect(handle.gallery.place.mode).toBe('slides');

    view.rerender(<HomeWithGallery props={{ ...props, configReady: true }} onHandle={onHandle} />);
    expect(await screen.findByText('What should Cowork work on?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    expect(handle.gallery.place.mode).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: 'Slides' })).toBeNull();
  });

  it('a console example placed while the gallery\'s list loads moves the gallery to its use case once it loads', async () => {
    let loaded;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => {
      loaded = () => resolve({ ok: true, json: async () => LIST });
    })));
    captureConsoleHandoff({ search: `?from=console&mode=slides&sample=${sampleId(slides.samples[0].label)}`, pathname: '/', hash: '' });
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
    expect(await screen.findByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
    expect(handle.gallery.place.mode).toBeNull();

    await act(async () => loaded());
    await waitFor(() => expect(handle.gallery.place.mode).toBe('slides'));
    expect(handle.gallery.open).toBe(false);
    act(() => handle.gallery.show('button'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Slides' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Use cases' })).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('a console example taken as Home first mounts moves the gallery to its use case under StrictMode too', async () => {
    captureConsoleHandoff({ search: `?from=console&mode=slides&sample=${sampleId(slides.samples[0].label)}`, pathname: '/', hash: '' });
    let handle;
    render(<StrictMode><HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} /></StrictMode>);
    expect(await screen.findByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
    await waitFor(() => expect(handle.gallery.place.mode).toBe('slides'));
    expect(handle.gallery.open).toBe(false);
  });

  it('a use case picked under the box while the gallery\'s list loads is the one the gallery opens on once it loads', async () => {
    let loaded;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => {
      loaded = () => resolve({ ok: true, json: async () => LIST });
    })));
    let handle;
    render(<HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Build website' }));
    expect(handle.gallery.place.mode).toBeNull();

    await act(async () => loaded());
    await waitFor(() => expect(handle.gallery.place.mode).toBe('website'));
    expect(handle.gallery.open).toBe(false);
  });

  it('Your work opened while the gallery\'s list loads leaves the gallery on the list once it loads', async () => {
    let loaded;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => {
      loaded = () => resolve({ ok: true, json: async () => LIST });
    })));
    let handle;
    render(<HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} />);
    await screen.findByRole('button', { name: 'Create slides' });
    act(() => handle.askOwnWork());
    expect(await screen.findByText('What should Cowork work on?')).toBeInTheDocument();

    await act(async () => loaded());
    await waitFor(() => expect(handle.gallery.available).toBe(true));
    expect(handle.gallery.place.mode).toBeNull();
    act(() => handle.gallery.show('button'));
    expect(await screen.findByRole('region', { name: 'Use cases' })).toBeInTheDocument();
  });

  describe('an example started from the gallery', () => {
    const EXAMPLE = 'Turn a report into a presentation';
    const START = 'Start from this example';
    const openExampleFromList = async (user, getHandle) => {
      await waitFor(() => expect(getHandle()?.gallery.available).toBe(true));
      const handle = getHandle();
      act(() => handle.gallery.show('button'));
      const list = await screen.findByRole('region', { name: 'Use cases' });
      await user.click(within(list).getByRole('button', { name: /^Slides/ }));
      await user.click((await screen.findAllByRole('button', { name: new RegExp(EXAMPLE) }))[0]);
      return screen.findByRole('button', { name: START });
    };
    const expectTheList = async () => {
      expect(await screen.findByRole('region', { name: 'Use cases' })).toBeVisible();
      expect(screen.queryByRole('button', { name: START })).toBeNull();
      expect(screen.queryByTestId('use-case-header')).toBeNull();
    };

    it('after a send, the gallery button opens the list of use cases, not the example', async () => {
      const props = baseProps();
      let handle;
      render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
      const user = userEvent.setup();
      await user.click(await openExampleFromList(user, () => handle));
      expect(await screen.findByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
      await user.type(screen.getByRole('textbox'), '{Enter}');
      await waitFor(() => expect(props.onSend).toHaveBeenCalledTimes(1));

      act(() => handle.backHome());
      act(() => handle.gallery.show('button'));
      await expectTheList();
    });

    it('after leaving Home without sending, the gallery button opens the list of use cases, not the example', async () => {
      let handle;
      render(<HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} />);
      const user = userEvent.setup();
      await user.click(await openExampleFromList(user, () => handle));
      expect(await screen.findByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();

      act(() => handle.leaveHome());
      act(() => handle.backHome());
      act(() => handle.gallery.show('button'));
      await expectTheList();
    });

    it('a search left in the gallery is gone after a send, and the list shows every use case', async () => {
      const props = baseProps();
      let handle;
      render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
      const user = userEvent.setup();
      await waitFor(() => expect(handle?.gallery.available).toBe(true));
      act(() => handle.gallery.show('button'));
      await user.type(await screen.findByRole('searchbox', { name: 'Search examples' }), 'zzz');
      expect(screen.queryByRole('region', { name: 'Use cases' })).toBeNull();
      await user.type(screen.getByRole('textbox'), 'A deck on Q3{Enter}');
      await waitFor(() => expect(props.onSend).toHaveBeenCalledTimes(1));

      act(() => handle.backHome());
      act(() => handle.gallery.show('button'));
      await expectTheList();
      expect(within(screen.getByRole('region', { name: 'Use cases' })).getByRole('button', { name: /^Slides/ })).toBeInTheDocument();
      expect(screen.getByRole('searchbox', { name: 'Search examples' })).toHaveValue('');
    });

    it('a send that stays on Home starts the gallery over too', async () => {
      const props = baseProps();
      let handle;
      render(<HomeWithGallery props={props} sendStaysOnHome onHandle={(h) => { handle = h; }} />);
      const user = userEvent.setup();
      await user.click(await openExampleFromList(user, () => handle));
      await screen.findByRole('button', { name: 'Remove Slides mode' });
      await user.type(screen.getByRole('textbox'), '{Enter}');
      await waitFor(() => expect(props.onSend).toHaveBeenCalledTimes(1));

      act(() => handle.gallery.show('button'));
      await expectTheList();
    });

    describe('every other way the box loses the use case also starts the gallery over', () => {
      const startExampleInSlides = async (user, getHandle) => {
        await user.click(await openExampleFromList(user, getHandle));
        expect(await screen.findByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
        expect(getHandle().gallery.place.openId).toBe('turn-a-report-into-a-presentation');
      };
      const reopenOnTheList = async (handle) => {
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull());
        if (handle.gallery.open) act(() => handle.gallery.hide('test'));
        act(() => handle.gallery.show('button'));
        await expectTheList();
      };

      it('the box\'s X', async () => {
        let handle;
        render(<HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} />);
        const user = userEvent.setup();
        await startExampleInSlides(user, () => handle);
        await user.click(screen.getByRole('button', { name: 'Remove Slides mode' }));
        await reopenOnTheList(handle);
      });

      it('closing the gallery on Slides, with an example open, before typing', async () => {
        let handle;
        render(<HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} />);
        const user = userEvent.setup();
        await openExampleFromList(user, () => handle);
        expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
        await user.click(screen.getAllByRole('button', { name: 'Hide the gallery' })[0]);
        await reopenOnTheList(handle);
      });

      it('Your work from the checklist', async () => {
        let handle;
        render(<HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} />);
        const user = userEvent.setup();
        await startExampleInSlides(user, () => handle);
        act(() => handle.askOwnWork());
        await reopenOnTheList(handle);
      });

      it('Your work from a console link, taken once setup stops blocking Home', async () => {
        captureConsoleHandoff({ search: '?from=console&start=own-work', pathname: '/', hash: '' });
        const props = { ...baseProps(), configReady: false };
        let handle;
        const onHandle = (h) => { handle = h; };
        const view = render(<HomeWithGallery props={props} onHandle={onHandle} />);
        const user = userEvent.setup();
        await openExampleFromList(user, () => handle);
        expect(handle.gallery.place).toMatchObject({ mode: 'slides', openId: 'turn-a-report-into-a-presentation' });
        view.rerender(<HomeWithGallery props={{ ...props, configReady: true }} onHandle={onHandle} />);
        expect(await screen.findByText('What should Cowork work on?')).toBeInTheDocument();
        await reopenOnTheList(handle);
      });

      it('the featured examples and Coding Mode', async () => {
        for (const next of [{ examplesRequest: 1 }, { codingModeEnabled: true }]) {
          const props = baseProps();
          let handle;
          const onHandle = (h) => { handle = h; };
          const view = render(<HomeWithGallery props={props} onHandle={onHandle} />);
          const user = userEvent.setup();
          await startExampleInSlides(user, () => handle);
          view.rerender(<HomeWithGallery props={{ ...props, ...next }} onHandle={onHandle} />);
          await reopenOnTheList(handle);
          view.unmount();
        }
      });

      it('an example with no use case started over Slides', async () => {
        let handle;
        render(<HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} />);
        const user = userEvent.setup();
        await startExampleInSlides(user, () => handle);
        const [entry] = handle.gallery.manifest.entries;
        act(() => handle.gallery.start({ ...entry, id: 'no-use-case', mode: null }, false));
        await reopenOnTheList(handle);
      });
    });

    it('"Use cases" on a use case shows the list and takes the use case out of the box', async () => {
      let handle;
      render(<HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} />);
      const user = userEvent.setup();
      await waitFor(() => expect(handle?.gallery.available).toBe(true));
      act(() => handle.gallery.show('button'));
      await user.click(within(await screen.findByRole('region', { name: 'Use cases' })).getByRole('button', { name: /^Slides/ }));
      expect(await screen.findByRole('heading', { level: 2, name: 'Slides' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
      // A use case has no search of its own.
      expect(screen.queryByRole('searchbox', { name: 'Search examples' })).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Back to use cases' }));
      expect(await screen.findByRole('region', { name: 'Use cases' })).toBeVisible();
      expect(screen.queryByTestId('use-case-header')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
      expect(screen.getByRole('searchbox', { name: 'Search examples' })).toHaveFocus();
      expect(handle.gallery.place).toMatchObject({ mode: null });
    });

    it('a plain close with the example open still reopens on that example', async () => {
      let handle;
      render(<HomeWithGallery props={baseProps()} onHandle={(h) => { handle = h; }} />);
      const user = userEvent.setup();
      await openExampleFromList(user, () => handle);
      await user.type(screen.getByRole('textbox'), 'My own notes');
      await user.click(screen.getAllByRole('button', { name: 'Hide the gallery' })[0]);
      expect(handle.gallery.open).toBe(false);
      expect(screen.queryByRole('button', { name: START })).toBeNull();

      act(() => handle.gallery.show('button'));
      expect(await screen.findByRole('button', { name: START })).toBeInTheDocument();
    });
  });

  describe('the way out under the box', () => {
    const LINE = /No deck to hand\? Pick/;

    it('offers Make a new deck under the box on Improve my deck only', async () => {
      render(<HomeWithGallery props={baseProps()} linkStart="improve" />);
      const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
      expect(screen.getByText(LINE)).toHaveTextContent('No deck to hand? Pick Make a new deck instead.');
      const user = userEvent.setup();
      await user.click(within(group).getByRole('radio', { name: /Make a new deck/ }));
      expect(screen.queryByText(LINE)).toBeNull();
      await user.click(within(group).getByRole('radio', { name: /Turn a document into slides/ }));
      expect(screen.queryByText(LINE)).toBeNull();
    });

    it('switches to Make a new deck, names it in the heading, focuses the box and records the pick', async () => {
      const props = baseProps();
      render(<HomeWithGallery props={props} linkStart="improve" />);
      const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
      trackUseCaseStartPicked.mockClear();
      await userEvent.setup().click(within(screen.getByText(LINE)).getByRole('button', { name: 'Make a new deck' }));
      expect(within(group).getByRole('radio', { name: /Make a new deck/ })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Let's make your presentation");
      expect(screen.getByPlaceholderText(MAKE)).toHaveFocus();
      expect(screen.queryByText(LINE)).toBeNull();
      expect(trackUseCaseStartPicked).toHaveBeenCalledTimes(1);
      expect(trackUseCaseStartPicked).toHaveBeenCalledWith('slides', 'make', { fromLink: false, where: 'gallery' });
      expect(props.onSend).not.toHaveBeenCalled();
    });

    it('goes once a file is attached to the box', async () => {
      const props = baseProps();
      const view = render(<HomeWithGallery props={props} linkStart="improve" />);
      await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
      expect(screen.getByText(LINE)).toBeInTheDocument();
      view.rerender(<HomeWithGallery props={{ ...props, attachments: [{ id: 'a1', name: 'q3.pptx', kind: 'file' }] }} linkStart="improve" />);
      expect(screen.queryByText(LINE)).toBeNull();
      expect(screen.getByPlaceholderText(IMPROVE)).toBeInTheDocument();
    });

    it('reads in the person\'s language', async () => {
      await act(async () => { await changeLocale('es'); });
      try {
        render(<HomeWithGallery props={baseProps()} linkStart="improve" />);
        await screen.findByRole('radiogroup', { name: '¿Cómo quieres empezar?' });
        expect(screen.getByText(/^¿No tienes la presentación a mano\?/)).toHaveTextContent('¿No tienes la presentación a mano? Elige Crear una presentación nueva.');
      } finally {
        await act(async () => { await changeLocale('en'); });
      }
    });
  });

  describe('a website link', () => {
    const arriveFromSite = () => {
      window.history.replaceState(null, '', '/?from=site&usecase=slides&start=make&landing=slides&campaign=c1');
      captureConsoleHandoff();
    };
    afterEach(() => window.history.replaceState(null, '', '/'));
    const expectSlidesWithMake = async () => {
      const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
      expect(within(group).getByRole('radio', { name: /Make a new deck/ })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('heading', { level: 2, name: 'Slides' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
      expect(screen.getByPlaceholderText(MAKE)).toBeInTheDocument();
    };

    it('on a fresh load opens the gallery on Slides with Make picked and Slides in the box', async () => {
      const props = { ...baseProps(), galleryOffered: true };
      arriveFromSite();
      render(<StrictMode><HomeWithGallery props={props} /></StrictMode>);
      await expectSlidesWithMake();
      expect(props.onSend).not.toHaveBeenCalled();
    });

    // Every text Home's heading shows, in order.
    const watchHeading = () => {
      const seen = [];
      const record = () => {
        const text = document.querySelector('h1')?.textContent ?? '';
        if (seen[seen.length - 1] !== text) seen.push(text);
      };
      const observer = new MutationObserver(record);
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      return { seen, record, stop: () => observer.disconnect() };
    };
    const GREETING = "Let's knock something off your list";
    const MAKE_HEADING = "Let's make your presentation";

    it.each([false, true])('on a fresh load types the start\'s heading, never the greeting, once (first visit: %s)', async (firstVisit) => {
      const props = { ...baseProps(), galleryOffered: true, skipIntro: false };
      arriveFromSite();
      const heading = watchHeading();
      try {
        render(<StrictMode><HomeWithGallery props={props} firstRun={firstVisit} holdForLink={siteLinkWaiting()} /></StrictMode>);
        await screen.findByRole('radiogroup', { name: 'How do you want to start?' }, { timeout: 8000 });
        await expectSlidesWithMake();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(MAKE_HEADING);
        heading.record();
      } finally {
        heading.stop();
      }
      const shown = heading.seen.filter(Boolean);
      expect(shown.some((text) => text.startsWith("Let's k"))).toBe(false);
      expect(shown.every((text) => MAKE_HEADING.startsWith(text))).toBe(true);
      // Typed once: each text is longer than the one before.
      expect(shown.every((text, i) => i === 0 || text.length > shown[i - 1].length)).toBe(true);
      expect(shown[shown.length - 1]).toBe(MAKE_HEADING);
    }, 15000);

    // Every heading shown while `run` goes, ending with the one on screen.
    const headingsDuring = async (run) => {
      const heading = watchHeading();
      try {
        await run();
        heading.record();
      } finally {
        heading.stop();
      }
      return heading.seen.filter(Boolean);
    };
    const neverGreets = (shown) => {
      expect(shown.some((text) => text.startsWith("Let's k"))).toBe(false);
      expect(shown[shown.length - 1]).toBe(MAKE_HEADING);
    };

    it('keeps the start\'s heading while setup blocks Home from the start, and the start lands once it clears', async () => {
      const props = { ...baseProps(), galleryOffered: true, skipIntro: false };
      arriveFromSite();
      const shown = await headingsDuring(async () => {
        const view = render(<HomeWithGallery props={{ ...props, configReady: false }} />);
        await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 300); }); });
        view.rerender(<HomeWithGallery props={props} />);
        await screen.findByRole('radiogroup', { name: 'How do you want to start?' }, { timeout: 8000 });
        await expectSlidesWithMake();
      });
      neverGreets(shown);
    }, 15000);

    it('keeps the start\'s heading when setup blocks Home mid-intro, and the start lands once it clears', async () => {
      const props = { ...baseProps(), galleryOffered: true, skipIntro: false };
      arriveFromSite();
      const shown = await headingsDuring(async () => {
        const view = render(<HomeWithGallery props={props} />);
        await waitFor(() => expect(document.querySelector('h1')?.textContent).toMatch(/^Let's m/), { timeout: 8000 });
        view.rerender(<HomeWithGallery props={{ ...props, configReady: false }} />);
        await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 300); }); });
        view.rerender(<HomeWithGallery props={props} />);
        await screen.findByRole('radiogroup', { name: 'How do you want to start?' }, { timeout: 8000 });
        await expectSlidesWithMake();
      });
      neverGreets(shown);
    }, 15000);

    it('gives way to the greeting when the gallery\'s list fails to load', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
      arriveFromSite();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} />);
      await screen.findByRole('button', { name: 'Remove Slides mode' });
      await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(GREETING));
      expect(screen.queryByRole('radiogroup')).toBeNull();
    });

    it('gives way to the greeting when the gallery\'s list never answers, once the read is given up', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        vi.stubGlobal('fetch', vi.fn((url, { signal }) => new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        })));
        arriveFromSite();
        render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} />);
        await screen.findByRole('button', { name: 'Remove Slides mode' });
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(MAKE_HEADING);
        await act(async () => { await vi.advanceTimersByTimeAsync(GALLERY_MANIFEST_TIMEOUT_MS - 1000); });
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(MAKE_HEADING);
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(GREETING);
        expect(screen.queryByRole('radiogroup')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a list that failed on a wide window doesn\'t stop a phone from typing the start\'s heading', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
      const props = { ...baseProps(), galleryOffered: true, skipIntro: false };
      arriveFromSite();
      let handle;
      const view = render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
      await waitFor(() => expect(handle?.gallery.failure).toBe('network'));
      const wide = window.innerWidth;
      let shown;
      try {
        shown = await headingsDuring(async () => {
          act(() => {
            window.innerWidth = 390;
            window.dispatchEvent(new Event('resize'));
            handle.setMobile(true);
            view.rerender(<HomeWithGallery props={{ ...props, galleryOffered: false }} onHandle={(h) => { handle = h; }} />);
          });
          await screen.findByRole('radiogroup', { name: 'How do you want to start?' }, { timeout: 8000 });
          expect(screen.getByPlaceholderText(MAKE)).toBeInTheDocument();
        });
      } finally {
        act(() => {
          window.innerWidth = wide;
          window.dispatchEvent(new Event('resize'));
        });
      }
      neverGreets(shown);
    }, 15000);

    it('keeps the start\'s heading while the gallery\'s list is slow, and the start lands when it loads', async () => {
      let loaded;
      vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { loaded = () => resolve({ ok: true, json: async () => LIST }); })));
      arriveFromSite();
      const shown = await headingsDuring(async () => {
        render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} />);
        await screen.findByRole('button', { name: 'Remove Slides mode' });
        await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 200); }); });
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(MAKE_HEADING);
        await act(async () => { loaded(); });
        await expectSlidesWithMake();
      });
      neverGreets(shown);
    });

    it('gives way to the greeting when the link has expired by the time it is taken', async () => {
      const props = { ...baseProps(), galleryOffered: true, skipIntro: false };
      arriveFromSite();
      const realNow = Date.now.bind(Date);
      render(<HomeWithGallery props={props} />);
      try {
        // Read while the intro types; taken after it, ten minutes too late.
        await waitFor(() => expect(document.querySelector('h1')?.textContent).toMatch(/^Let's m/), { timeout: 8000 });
        vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 11 * 60 * 1000);
        await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(GREETING), { timeout: 8000 });
      } finally {
        vi.mocked(Date.now).mockRestore?.();
      }
      expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
    }, 15000);

    it('gives way to the greeting once the start in the box is used up', async () => {
      arriveFromSite();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} />);
      await expectSlidesWithMake();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(MAKE_HEADING);
      const prompts = screen.getByRole('region', { name: 'Or start from a prompt' });
      await userEvent.setup().click(prompts.querySelector('[data-entry-id]'));
      expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(GREETING);
    });

    it('gives way to the greeting when Slides leaves the box before the start is handed over', async () => {
      vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
      arriveFromSite();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} />);
      const chip = await screen.findByRole('button', { name: 'Remove Slides mode' });
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(MAKE_HEADING);
      await userEvent.setup().click(chip);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(GREETING);
    });

    it('types the greeting where nothing can hand the start over (no gallery, not a phone)', async () => {
      arriveFromSite();
      const heading = watchHeading();
      try {
        render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: false, skipIntro: false }} />);
        await screen.findByRole('button', { name: 'Remove Slides mode' }, { timeout: 8000 });
        heading.record();
      } finally {
        heading.stop();
      }
      const shown = heading.seen.filter(Boolean);
      expect(shown.every((text) => GREETING.startsWith(text))).toBe(true);
      expect(shown[shown.length - 1]).toBe(GREETING);
    }, 15000);

    it('on a first visit opens the gallery once, on Slides with Make, recorded as one first-visit opening from the link, and not saved', async () => {
      trackGalleryShown.mockClear();
      const props = { ...baseProps(), galleryOffered: true };
      arriveFromSite();
      render(<HomeWithGallery props={props} firstRun holdForLink={siteLinkWaiting()} />);
      await expectSlidesWithMake();
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
      expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
      expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBeNull();
    });

    it('with the gallery last closed, still opens on Slides with Make', async () => {
      window.localStorage.setItem(GALLERY_OPEN_KEY, '0');
      const props = { ...baseProps(), galleryOffered: true };
      arriveFromSite();
      render(<HomeWithGallery props={props} holdForLink={siteLinkWaiting()} />);
      await expectSlidesWithMake();
      expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('0');
    });

    it('after the link opens the gallery, a use case the person opens under the box is saved as their choice', async () => {
      arriveFromSite();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} firstRun holdForLink={siteLinkWaiting()} />);
      await expectSlidesWithMake();
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Hide the gallery' }));
      expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('0');
      await user.click(screen.getByRole('button', { name: 'Build website' }));
      expect(await screen.findByTestId('use-case-header')).toBeInTheDocument();
      expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('1');
    });

    it('after the link opens the gallery, a use case the person picks from its list is saved as their choice', async () => {
      arriveFromSite();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} firstRun holdForLink={siteLinkWaiting()} />);
      await expectSlidesWithMake();
      expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBeNull();
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Back to use cases' }));
      const list = await screen.findByRole('region', { name: 'Use cases' });
      await user.click(within(list).getByRole('button', { name: /^Slides/ }));
      await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
      expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('1');
    });

    describe('while the task list is still loading', () => {
      const pause = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
      // The link opens the gallery at once; only its record waits for the list.
      const arriveLoading = async ({ realTasks = null } = {}) => {
        trackGalleryShown.mockClear();
        arriveFromSite();
        const held = siteLinkWaiting();
        const props = { ...baseProps(), galleryOffered: true };
        let handle;
        const view = render(
          <HomeWithGallery props={props} holdForLink={held} tasksStatus="loading" realTasks={realTasks} onHandle={(h) => { handle = h; }} />,
        );
        await expectSlidesWithMake();
        await pause();
        expect(trackGalleryShown).not.toHaveBeenCalled();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(MAKE_HEADING);
        const settle = async (status) => {
          view.rerender(
            <HomeWithGallery props={props} holdForLink={held} tasksStatus={status} realTasks={realTasks} onHandle={(h) => { handle = h; }} />,
          );
          await pause();
        };
        return { settle, handle: () => handle };
      };

      it('opens on Slides with Make at once, recorded once it is ready, as a first visit from the link', async () => {
        const { settle } = await arriveLoading();
        await settle('ready');
        await expectSlidesWithMake();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(MAKE_HEADING);
        expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
      });

      it('for someone with tasks, recorded as not a first visit', async () => {
        const { settle } = await arriveLoading({ realTasks: [{ id: 'a' }] });
        await settle('ready');
        await expectSlidesWithMake();
        expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: false, fromLink: true }]]);
      });

      it('when the list fails, recorded as not a first visit', async () => {
        const { settle } = await arriveLoading();
        await settle('failed');
        await expectSlidesWithMake();
        expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: false, fromLink: true }]]);
      });

      it('a gallery the person opens and closes meanwhile stays closed once it is ready, with the link\'s one record', async () => {
        const { settle, handle } = await arriveLoading();
        const user = userEvent.setup();
        await user.click(screen.getByRole('button', { name: 'Hide the gallery' }));
        act(() => handle().gallery.show('button'));
        await screen.findByRole('button', { name: 'Hide the gallery' });
        await user.click(screen.getByRole('button', { name: 'Hide the gallery' }));
        expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('0');
        trackGalleryShown.mockClear();
        await settle('ready');
        expect(screen.queryByRole('button', { name: 'Hide the gallery' })).toBeNull();
        expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('0');
        expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
      });

      it('"Use cases" meanwhile isn\'t undone once it is ready', async () => {
        const { settle } = await arriveLoading();
        await userEvent.setup().click(screen.getByRole('button', { name: 'Back to use cases' }));
        expect(await screen.findByRole('region', { name: 'Use cases' })).toBeInTheDocument();
        await settle('ready');
        expect(screen.getByRole('region', { name: 'Use cases' })).toBeInTheDocument();
        expect(screen.queryByRole('radiogroup')).toBeNull();
        expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
      });

      it('a use case picked from the list meanwhile opens at once and is saved as the person\'s', async () => {
        const { settle } = await arriveLoading();
        const user = userEvent.setup();
        await user.click(screen.getByRole('button', { name: 'Back to use cases' }));
        const list = await screen.findByRole('region', { name: 'Use cases' });
        await user.click(within(list).getByRole('button', { name: /^Slides/ }));
        const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
        expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('1');
        // The gallery was already open, so the pick is no new opening to record.
        expect(trackGalleryShown).not.toHaveBeenCalled();
        await settle('ready');
        for (const radio of within(group).getAllByRole('radio')) expect(radio).toHaveAttribute('aria-checked', 'false');
        expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBe('1');
        expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
      });
    });

    it('a link with no start on a first visit opens on Slides once, and isn\'t saved', async () => {
      trackGalleryShown.mockClear();
      window.history.replaceState(null, '', '/?from=site&usecase=slides&landing=slides');
      captureConsoleHandoff();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} firstRun holdForLink={siteLinkWaiting()} />);
      expect(await screen.findByRole('heading', { level: 2, name: 'Slides' })).toBeInTheDocument();
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
      expect(trackGalleryShown.mock.calls).toEqual([['mode', { firstVisit: true, fromLink: true }]]);
      expect(window.localStorage.getItem(GALLERY_OPEN_KEY)).toBeNull();
    });

    it('a link that is gone by the time Home takes it lets the gallery open by itself on a first visit', async () => {
      trackGalleryShown.mockClear();
      arriveFromSite();
      const held = siteLinkWaiting();
      window.sessionStorage.clear();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} firstRun holdForLink={held} />);
      await waitFor(() => expect(trackGalleryShown).toHaveBeenCalledWith('first_run', { firstVisit: true, fromLink: false }));
      expect(trackGalleryShown).toHaveBeenCalledTimes(1);
    });

    it('a link whose gallery list fails lets the gallery open by itself on a first visit, to show the failure', async () => {
      trackGalleryShown.mockClear();
      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
      arriveFromSite();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} firstRun holdForLink={siteLinkWaiting()} />);
      await waitFor(() => expect(trackGalleryShown).toHaveBeenCalledWith('first_run', { firstVisit: true, fromLink: false }));
    });

    it('a link Home doesn\'t apply (Code mode) lets the gallery open by itself on a first visit', async () => {
      trackGalleryShown.mockClear();
      arriveFromSite();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true, codingModeEnabled: true }} firstRun holdForLink={siteLinkWaiting()} />);
      await waitFor(() => expect(trackGalleryShown).toHaveBeenCalledWith('first_run', { firstVisit: true, fromLink: false }));
    });

    it('a link the person moves on from before the list loads lets the gallery open by itself on a first visit', async () => {
      trackGalleryShown.mockClear();
      let loaded;
      vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { loaded = () => resolve({ ok: true, json: async () => LIST }); })));
      arriveFromSite();
      render(<HomeWithGallery props={{ ...baseProps(), galleryOffered: true }} firstRun holdForLink={siteLinkWaiting()} />);
      await screen.findByRole('button', { name: 'Remove Slides mode' });
      await userEvent.click(screen.getByRole('button', { name: 'Remove Slides mode' }));
      await act(async () => { loaded(); });
      await waitFor(() => expect(trackGalleryShown).toHaveBeenCalledWith('first_run', { firstVisit: true, fromLink: false }));
      expect(trackGalleryShown).toHaveBeenCalledTimes(1);
    });

    it('arriving while Home is closed still opens on Slides with Make once Home opens', async () => {
      const props = { ...baseProps(), galleryOffered: true };
      let handle;
      render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
      await waitFor(() => expect(handle?.gallery.manifest).toBeTruthy());
      act(() => handle.leaveHome());
      arriveFromSite();
      act(() => handle.backHome());
      await expectSlidesWithMake();
    });
  });

  it('keeps the start picked while the person types in the box with the gallery open', async () => {
    const props = baseProps();
    render(<HomeWithGallery props={props} linkStart="improve" />);
    const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    await userEvent.setup().type(screen.getByPlaceholderText(IMPROVE), 'Cut it to 10 slides');
    expect(within(group).getByRole('radio', { name: /Improve my deck/ })).toHaveAttribute('aria-checked', 'true');
    expect(attachArea()).toBeInTheDocument();
  });

  it('"Use cases" in the gallery lets go of the Slides start, so Slides chosen again starts with none', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} linkStart="document" onHandle={(h) => { handle = h; }} />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back to use cases' }));
    act(() => handle.gallery.setPlace((place) => ({ ...place, mode: 'slides' })));
    const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    for (const radio of within(group).getAllByRole('radio')) expect(radio).toHaveAttribute('aria-checked', 'false');
  });

  it('a start picked over an example left untouched in the box takes the example out', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => {});
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Create slides' }));
    const sample = slides.samples[0];
    act(() => handle.gallery.start({ id: 'turn-a-report-into-a-presentation', mode: slides, title: 'Turn a report into a presentation', sample }, false));
    await waitFor(() => expect(screen.getByPlaceholderText(slides.placeholder)).toHaveValue(sample.prompt));

    act(() => handle.gallery.show('button'));
    const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    await user.click(within(group).getByRole('radio', { name: /Make a new deck/ }));
    await waitFor(() => expect(screen.getByPlaceholderText(MAKE)).toHaveValue(''));
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('a start picked over an example the person edited keeps their text', async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => {});
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Create slides' }));
    const sample = slides.samples[0];
    act(() => handle.gallery.start({ id: 'turn-a-report-into-a-presentation', mode: slides, title: 'Turn a report into a presentation', sample }, false));
    const box = await screen.findByDisplayValue(sample.prompt);
    await user.type(box, ' for the board');

    act(() => handle.gallery.show('button'));
    const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    await user.click(within(group).getByRole('radio', { name: /Make a new deck/ }));
    expect(screen.getByPlaceholderText(MAKE)).toHaveValue(`${sample.prompt} for the board`);
  });
});

describe('Home\'s heading follows the start in the box', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => LIST }))));
  afterEach(() => vi.unstubAllGlobals());
  const GREETING = "Let's knock something off your list";
  const heading = () => screen.getByRole('heading', { level: 1 });

  it.each([
    ['make', "Let's make your presentation"],
    ['improve', "Let's improve your deck"],
    ['document', "Let's turn your document into slides"],
  ])('the %s start names itself in the heading', async (start, text) => {
    render(<HomeWithGallery props={baseProps()} linkStart={start} />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    expect(heading()).toHaveTextContent(text);
  });

  it('switching start changes the heading, and Slides with no start keeps the greeting', async () => {
    render(<HomeWithGallery props={baseProps()} />);
    const user = userEvent.setup();
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => {});
    expect(heading()).toHaveTextContent(GREETING);
    await user.click(screen.getByRole('button', { name: 'Create slides' }));
    const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    expect(heading()).toHaveTextContent(GREETING);
    await user.click(within(group).getByRole('radio', { name: /Improve my deck/ }));
    expect(heading()).toHaveTextContent("Let's improve your deck");
    await user.click(within(group).getByRole('radio', { name: /Turn a document into slides/ }));
    expect(heading()).toHaveTextContent("Let's turn your document into slides");
  });

  it('a send gives the heading back to the greeting', async () => {
    const props = baseProps();
    render(<HomeWithGallery props={props} linkStart="make" sendStaysOnHome />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    await userEvent.setup().type(screen.getByPlaceholderText(MAKE), 'A deck on Q3{Enter}');
    await waitFor(() => expect(props.onSend).toHaveBeenCalledTimes(1));
    expect(heading()).toHaveTextContent(GREETING);
  });

  it('"Back to use cases" gives the heading back to the greeting', async () => {
    render(<HomeWithGallery props={baseProps()} linkStart="improve" />);
    await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    expect(heading()).toHaveTextContent("Let's improve your deck");
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back to use cases' }));
    expect(heading()).toHaveTextContent(GREETING);
  });

  it('reads in the person\'s language', async () => {
    await act(async () => { await changeLocale('es'); });
    try {
      render(<HomeWithGallery props={baseProps()} linkStart="document" />);
      await screen.findByRole('radiogroup', { name: '¿Cómo quieres empezar?' });
      expect(heading()).toHaveTextContent('Convirtamos tu documento en diapositivas');
    } finally {
      await act(async () => { await changeLocale('en'); });
    }
  });
});

describe('The gallery opened on its own lists the use cases', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => LIST }))));
  afterEach(() => vi.unstubAllGlobals());

  const openOnItsOwn = async () => {
    const props = baseProps();
    let handle;
    render(<HomeWithGallery props={props} onHandle={(h) => { handle = h; }} />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => {});
    act(() => handle.gallery.show('button'));
    const list = await screen.findByRole('region', { name: 'Use cases' });
    return { props, list };
  };

  it('picking Slides there selects Slides in the box and offers its three starts, none picked, sending nothing', async () => {
    const { props, list } = await openOnItsOwn();
    const slidesRow = within(list).getAllByRole('button')[0];
    expect(slidesRow).toHaveAccessibleName('Slides 3 ways to start · 1 finished example');
    await userEvent.setup().click(slidesRow);

    const group = await screen.findByRole('radiogroup', { name: 'How do you want to start?' });
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    for (const radio of within(group).getAllByRole('radio')) expect(radio).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('button', { name: 'Remove Slides mode' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(slides.placeholder)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Use cases' })).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();

    await userEvent.setup().click(within(group).getByRole('radio', { name: /Improve my deck/ }));
    expect(screen.getByPlaceholderText(IMPROVE)).toBeInTheDocument();
  });

  it('comes back once "Use cases" is clicked on Slides in the gallery', async () => {
    const { list } = await openOnItsOwn();
    const user = userEvent.setup();
    await user.click(within(list).getAllByRole('button')[0]);
    await user.click(await screen.findByRole('button', { name: 'Back to use cases' }));
    expect(await screen.findByRole('region', { name: 'Use cases' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Slides mode' })).toBeNull();
  });
});
