/*
 * The shared browser's Browser switch and pane through App, as GET
 * /browse/status answers. A status answer that turns false only hides the +
 * menu's switch: a task started from Home keeps the Off the person set. A
 * task's pane and its web warm-up open only where the browser is offered, so
 * an account it isn't offered to opens no pane for an old Browser step and
 * starts no browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  fetchSessions: vi.fn(),
  fetchSessionResult: vi.fn(),
  fetchBrowseStatus: vi.fn(),
  provisionBrowser: vi.fn(),
  embedBrowser: vi.fn(),
  openBrowserAt: vi.fn(),
}));

const streams = [];

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchSessions: (...args) => spies.fetchSessions(...args),
  fetchSession: vi.fn(async (id) => ({ id, messages: [], hasMoreMessages: false, messagesCursor: null })),
  fetchSessionResult: (...args) => spies.fetchSessionResult(...args),
  fetchOlderMessages: vi.fn(async () => ({ messages: [] })),
  fetchConversationList: vi.fn(async () => []),
  fetchProjects: vi.fn(async () => [{ name: 'general', path: '/tmp/general' }]),
  fetchComparisons: vi.fn(async () => ({ comparisons: [], hasMore: false })),
  fetchArtifacts: vi.fn(async () => []),
  // The browser is off until turned on (Beta): these tests turn it on.
  fetchSettings: vi.fn(async () => ({ configReady: true, browserEnabled: true })),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: vi.fn(async () => null),
  fetchConnector: vi.fn(async () => ({})),
  fetchSavedConnection: vi.fn(async () => ({})),
  fetchBrowseStatus: (...args) => spies.fetchBrowseStatus(...args),
  provisionBrowser: (...args) => spies.provisionBrowser(...args),
  embedBrowser: (...args) => spies.embedBrowser(...args),
  openBrowserAt: (...args) => spies.openBrowserAt(...args),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
  cancelResponse: vi.fn(async () => ({})),
  streamNewSession: (...args) => {
    const handle = { kind: 'new', text: args[0], opts: args[args.length - 1], abort: vi.fn() };
    streams.push(handle);
    return handle;
  },
  streamMessage: (...args) => {
    const handle = { kind: 'reply', opts: args[args.length - 1], abort: vi.fn() };
    streams.push(handle);
    return handle;
  },
}));

vi.mock('../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    host: {
      ...actual.host,
      isElectron: false,
      isWeb: true,
      supportsInAppBrowser: false,
      isMac: () => false,
      getApiOrigin: () => 'http://localhost:1',
      openPath: vi.fn(),
      openExternal: vi.fn(),
      onUpdateStatus: () => () => {},
      onOAuthRefreshError: () => () => {},
      onMindsHubAuthChanged: () => () => {},
      serverDiagnostics: vi.fn(async () => ({})),
      getShellUpdate: vi.fn(async () => null),
      removeCodingTask: vi.fn(async () => ({})),
    },
    getAccessToken: vi.fn(async () => null),
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
  };
});

vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: false, enabled: false, state: 'disabled', setEnabled: () => {} }),
}));
vi.mock('./code/CodeView', () => ({ default: () => null }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

import App from './App';
import { __resetDraftsForTests } from './lib/draftStore';
import { browserStep } from './lib/browserSession';
import { OWN_DECISIONS_LINE, UNCONFIRMED_DECISIONS_LINE, WEB_JEV_LINE } from './views/settings/BrowserSettingsSection';

const AVAILABLE = { enabled: true, available: true, status: 'none' };
const NOT_ENTITLED = { enabled: true, available: false, status: 'not_entitled' };

const width = window.innerWidth;
let iframeLoading;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  __resetDraftsForTests();
  streams.length = 0;
  spies.fetchSessions.mockReset().mockResolvedValue([]);
  spies.fetchSessionResult.mockReset();
  spies.fetchBrowseStatus.mockReset();
  spies.provisionBrowser.mockReset().mockResolvedValue({ status: 'starting' });
  spies.openBrowserAt.mockReset().mockResolvedValue({ session_id: 't-abc' });
  spies.embedBrowser.mockReset().mockResolvedValue({
    session_id: 't-abc',
    view_url: `${window.location.origin}/browser/sessions/t-abc/view?et=tok`,
    ticket_expires_at: 1_900_000_000,
    lease_expires_at: 1_900_000_780,
  });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
  iframeLoading = window.happyDOM.settings.disableIframePageLoading;
  window.happyDOM.settings.disableIframePageLoading = true;
});

afterEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.happyDOM.settings.disableIframePageLoading = iframeLoading;
});

function savedTask(id, messages) {
  return { id, title: `Task ${id}`, status: 'idle', projectName: 'general', hasMoreMessages: false, messagesCursor: null, messages };
}

/* Opens a task, so App has seen the backend online, then goes Home, where
   HomeView mounts straight at its composer. */
async function openHomeComposer(user) {
  spies.fetchSessions.mockResolvedValue([{ id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' }]);
  spies.fetchSessionResult.mockResolvedValue({ status: 'ok', task: savedTask('conv-a', []) });
  render(<App />);
  await user.click(await screen.findByText('Alpha task'));
  await user.click(screen.getByRole('button', { name: /new task/i }));
  return waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta) throw new Error('composer not mounted');
    return ta;
  });
}

function pane() {
  return screen.queryByRole('complementary', { name: 'Browser mode' });
}

/* Opens a saved task whose last turn used the browser, and clicks that
   turn's Browser step. */
async function openPastBrowserStep(id) {
  spies.fetchSessions.mockResolvedValue([{ id, title: `Task ${id}`, messages: [], status: 'idle', projectName: 'general' }]);
  spies.fetchSessionResult.mockResolvedValue({
    status: 'ok',
    task: savedTask(id, [
      { id: 'u1', role: 'user', content: 'Check the site' },
      { id: 'a1', role: 'assistant', content: 'Done.', steps: [browserStep({ session_id: 't-abc' }, 1)] },
    ]),
  });
  const user = userEvent.setup();
  render(<App />);
  await waitFor(() => expect(spies.fetchBrowseStatus).toHaveBeenCalled());
  await user.click(await screen.findByText(`Task ${id}`));

  // The transcript folds a turn's steps: unfold them, then click the Browser step.
  await screen.findAllByText('Done.');
  if (!screen.queryAllByText('Opened the browser').length) {
    const toggle = screen.getAllByRole('button', { expanded: false }).find((b) => b.closest('.answer-turn'));
    await act(async () => { fireEvent.click(toggle); });
  }
  await act(async () => { fireEvent.click(screen.getAllByText('Opened the browser')[0]); });
  await act(async () => {});
}

// The pane's note, closed under the pane until the person opens it.
function paneNote() {
  return pane()?.querySelector('details.browser-panel__note');
}

describe('the Browser switch and pane through App', () => {
  it.each([
    ['no decisions model picks its steps', { ...AVAILABLE, decisions_model: null }, {}],
    ['the web with an LLM provider other than MindsHub', AVAILABLE, { planningProvider: 'anthropic' }],
  ])('offers no Browser switch where the browser does not run: %s', async (_name, status, settings) => {
    const { fetchSettings } = await import('./api');
    fetchSettings.mockResolvedValue({ configReady: true, browserEnabled: true, ...settings });
    try {
      spies.fetchBrowseStatus.mockResolvedValue(status);
      const user = userEvent.setup();
      await openHomeComposer(user);
      await waitFor(() => expect(spies.fetchBrowseStatus).toHaveBeenCalled());
      await act(async () => {});
      await user.click(screen.getByRole('button', { name: 'Add context' }));
      expect(screen.queryByRole('switch', { name: /the browser (on|off) for this task/ })).toBeNull();
    } finally {
      fetchSettings.mockResolvedValue({ configReady: true, browserEnabled: true });
    }
  });

  it("keeps the person's Off for a task started from Home after a re-ask hides the switch", async () => {
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    const user = userEvent.setup();
    const composer = await openHomeComposer(user);

    await user.click(screen.getByRole('button', { name: 'Add context' }));
    await user.click(await screen.findByRole('switch', { name: 'Turn the browser off for this task' }));
    expect(screen.getByRole('switch', { name: 'Turn the browser on for this task' })).toBeInTheDocument();

    // The window gets focus, and this read answers that the browser isn't offered now.
    spies.fetchBrowseStatus.mockResolvedValue(NOT_ENTITLED);
    const asked = spies.fetchBrowseStatus.mock.calls.length;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(spies.fetchBrowseStatus.mock.calls.length).toBeGreaterThan(asked));
    await waitFor(() => expect(screen.queryByRole('switch', { name: /the browser (on|off) for this task/ })).toBeNull());

    await user.click(composer);
    await user.keyboard('Check the site{Enter}');
    await waitFor(() => expect(streams).toHaveLength(1));
    expect(streams[0].kind).toBe('new');
    expect(streams[0].opts.browserOff).toBe(true);
  });

  it('opening the web app, signed in with the browser offered, starts no browser until a task needs it', async () => {
    const { getAccessToken } = await import('../platform/host');
    const claims = btoa(JSON.stringify({ sub: 'user-1', email: 'person@example.com' })).replace(/=+$/, '');
    getAccessToken.mockResolvedValue(`header.${claims}.signature`);
    try {
      spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
      render(<App />);
      await waitFor(() => expect(spies.fetchBrowseStatus).toHaveBeenCalled());
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
      // A shown tab coming back doesn't start one either.
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      await act(async () => {});
      expect(spies.provisionBrowser).not.toHaveBeenCalled();
    } finally {
      getAccessToken.mockResolvedValue(null);
    }
  });

  it.each([
    ['not offered to the account', NOT_ENTITLED, 'conv-not-offered', false],
    ['offered', AVAILABLE, 'conv-offered', true],
  ])('opens the pane for a past Browser step, and warms the browser, only where it is offered: %s', async (_name, status, id, opens) => {
    spies.fetchBrowseStatus.mockResolvedValue(status);
    await openPastBrowserStep(id);

    if (opens) {
      expect(pane()).not.toBeNull();
      expect(spies.embedBrowser).toHaveBeenCalledWith('t-abc');
      expect(spies.provisionBrowser).toHaveBeenCalled();
    } else {
      expect(pane()).toBeNull();
      expect(spies.embedBrowser).not.toHaveBeenCalled();
      expect(spies.provisionBrowser).not.toHaveBeenCalled();
    }
  });

  it('a task sent from Home with the browser beside it on a page names its site, and opens its browser there', async () => {
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    const user = userEvent.setup();
    const composer = await openHomeComposer(user);
    await user.click(screen.getByRole('button', { name: 'Show browser' }));
    // Beside Home, not over it: the composer stays usable.
    const frame = await waitFor(() => {
      const found = pane()?.querySelector('iframe');
      if (!found) throw new Error('no viewer yet');
      return found;
    });
    expect(pane()).not.toHaveClass('is-floating');
    const win = { postMessage: vi.fn() };
    Object.defineProperty(frame, 'contentWindow', { configurable: true, get: () => win });
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'browser-viewer-ready' }, source: win }));
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'browser-viewer-url', url: 'https://www.united.com/en/us?f=SFO&t=WAS' }, source: win }));
    });

    await user.click(composer);
    await user.keyboard('Find nonstop flights to DC{Enter}');
    await waitFor(() => expect(streams).toHaveLength(1));
    const { text, opts } = streams[0];
    expect(text).toMatch(/^Find nonstop flights to DC\n\n\[The browser beside this request/);
    // The prompt names only the site's origin, never text the site chose (its
    // path or query); the task's browser reopens the whole page, its search kept.
    expect(text).toContain('a page from https://www.united.com open in the shared browser');
    expect(text).not.toContain('/en/us');
    expect(text).not.toContain('f=SFO');
    expect(opts.conversationId).toBeTruthy();
    await waitFor(() => expect(spies.openBrowserAt).toHaveBeenCalledWith(opts.conversationId, 'https://www.united.com/en/us?f=SFO&t=WAS'));
  });

  it("a question from the viewer's address bar lands in Home's composer, unsent", async () => {
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    const user = userEvent.setup();
    const composer = await openHomeComposer(user);
    await user.click(screen.getByRole('button', { name: 'Show browser' }));
    const frame = await waitFor(() => {
      const found = pane()?.querySelector('iframe');
      if (!found) throw new Error('no viewer yet');
      return found;
    });
    const win = { postMessage: vi.fn() };
    Object.defineProperty(frame, 'contentWindow', { configurable: true, get: () => win });
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'browser-viewer-ready' }, source: win }));
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'browser-viewer-ask', text: 'email the files to me' }, source: win }));
    });
    await waitFor(() => expect(composer.value).toBe('Search the web in the browser for: email the files to me'));
    expect(streams).toHaveLength(0);
  });

  /* The status names what picks the browser's steps, and the pane's note
     says what that model gets, as Settings does. */
  it.each([
    ["the organization's own decision model", 'own', OWN_DECISIONS_LINE, WEB_JEV_LINE],
    ['Jev on MindsHub', 'mindshub', WEB_JEV_LINE, OWN_DECISIONS_LINE],
  ])("a task's pane names %s when the status says it picks the steps", async (_name, decisionsModel, said, unsaid) => {
    spies.fetchBrowseStatus.mockResolvedValue({ ...AVAILABLE, decisions_model: decisionsModel });
    await openPastBrowserStep(`conv-${decisionsModel}`);
    expect(paneNote()).toHaveTextContent(said);
    expect(paneNote()).not.toHaveTextContent(unsaid);
  });

  /* A failed first read keeps the browser on, before any answer names what
     picks its steps. The note names neither model until one does. */
  it('a task pane opened before the status answers names neither model, then the one the status names', async () => {
    spies.fetchBrowseStatus.mockRejectedValue(Object.assign(new Error('API /browse/status returned 424'), { status: 424 }));
    await openPastBrowserStep('conv-unconfirmed');
    expect(paneNote()).toHaveTextContent(UNCONFIRMED_DECISIONS_LINE);
    expect(paneNote()).not.toHaveTextContent(WEB_JEV_LINE);
    expect(paneNote()).not.toHaveTextContent(OWN_DECISIONS_LINE);

    spies.fetchBrowseStatus.mockResolvedValue({ ...AVAILABLE, decisions_model: 'own' });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(paneNote()).toHaveTextContent(OWN_DECISIONS_LINE));
    expect(paneNote()).not.toHaveTextContent(UNCONFIRMED_DECISIONS_LINE);
  });

  it("the pane shown from Home names the organization's own decision model when the status says it picks the steps", async () => {
    spies.fetchBrowseStatus.mockResolvedValue({ ...AVAILABLE, decisions_model: 'own' });
    const user = userEvent.setup();
    await openHomeComposer(user);
    await user.click(screen.getByRole('button', { name: 'Show browser' }));
    await waitFor(() => expect(paneNote()).toHaveTextContent(OWN_DECISIONS_LINE));
    expect(paneNote()).not.toHaveTextContent(/Jev/);
  });
});
