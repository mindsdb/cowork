import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

const embedBrowser = vi.fn();
vi.mock('../../api', () => ({ embedBrowser: (...args) => embedBrowser(...args) }));

import { BrowserPanel, RECONNECT_QUIET_MS, START_FADE_MS, STARTING_TIMEOUT_MS, isBlankPage, webPaneNote } from './BrowserPanel';
import { QUICK_CLOSE_MS, RELINK_RETRY_MAX_MS, RELINK_RETRY_MS, RELINK_WAIT_MS } from '../../lib/browserSession';
import viewerMessages from '../../__fixtures__/browser-viewer/messages.json';
import { handBackBrowser, handedBack, resetHandBack } from '../../lib/browserHandBack';
import { OWN_DECISIONS_LINE, UNCONFIRMED_DECISIONS_LINE, WEB_JEV_LINE, WEB_SIGN_INS, WEB_TURN_END_LINE } from '../../views/settings/BrowserSettingsSection';

const VIEW = `${window.location.origin}/browser/sessions/t-abc/view?et=tok`;
import embedAnswer from '../../__fixtures__/browser-router/embed_answer.json';

const TICKET_EXPIRES = 1_900_000_000;
const link = (n = 1) => ({
  session_id: 't-abc',
  view_url: `${VIEW}${n}`,
  ticket_expires_at: TICKET_EXPIRES,
  lease_expires_at: TICKET_EXPIRES + 780,
});

let visibility = 'visible';

function setVisibility(state) {
  visibility = state;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}

/* The keys each viewer message carries, by its type, sorted: the browser
   service's payload_keys. */
const PAYLOAD_KEYS = Object.fromEntries(
  [viewerMessages.viewer_to_pane, viewerMessages.pane_to_viewer_port, viewerMessages.pane_to_viewer_window]
    .flatMap(Object.entries)
    .map(([name, type]) => [type, [...viewerMessages.payload_keys[name]].sort()]),
);

/* Each frame window and port the pane can post to in a test. After the
   test, each message the pane posted to one carries exactly the keys of its
   type. */
const viewerTargets = [];

/* happy-dom loads no page into the frame here, so it has no window of its
   own: give it one the test can see messages go to and come from. */
function frameWindow() {
  const frame = screen.getByTitle('Browser mode');
  if (!frame.__testWindow) {
    const win = { postMessage: vi.fn() };
    Object.defineProperty(frame, 'contentWindow', { configurable: true, get: () => win });
    frame.__testWindow = win;
    viewerTargets.push(win);
  }
  return frame.__testWindow;
}

/* A message from `source`. A viewer message carries no key its type lacks
   in the browser service's list, so the pane reads each one by that list's
   key. */
function messageFrom(source, data, ports) {
  const keys = PAYLOAD_KEYS[data?.type];
  if (keys) expect(Object.keys(data).filter((key) => !keys.includes(key)), data.type).toEqual([]);
  act(() => { window.dispatchEvent(new MessageEvent('message', { data, source, ports })); });
}

/* The MessagePort a viewer that takes tickets in place transfers with its
   ready message. */
function fakePort() {
  const port = { postMessage: vi.fn(), close: vi.fn() };
  viewerTargets.push(port);
  return port;
}

// Every message the pane posted to the frame's window that carries a ticket: none may.
function ticketsOnWindow() {
  return frameWindow().postMessage.mock.calls.filter(([message]) => message?.type === 'browser-viewer-ticket' || message?.ticket !== undefined);
}

/* The browser service's dropped connection, step by step: the viewer's
   ready with its port, live, closed 1006, the pane's ticket, live again. */
const DROP = viewerMessages.drop_sequence;
const [DROP_READY, DROP_LIVE, DROP_CLOSED, DROP_TICKET, DROP_LIVE_AGAIN] = DROP;

// One viewer step of the drop sequence, from this pane's own frame.
function fromViewer(step, port, fields = {}) {
  messageFrom(frameWindow(), { ...step.message, ...fields }, step.carries_port ? [port] : undefined);
}

// A viewer the person clicked into as it loaded, which took the keyboard and went live, with its port.
async function liveViewer() {
  render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
  await flush();
  const frame = screen.getByTitle('Browser mode');
  frame.focus();
  const port = fakePort();
  fromViewer(DROP_READY, port);
  fromViewer(DROP_LIVE, port);
  expect(document.activeElement).toBe(frame);
  return { frame, port };
}

// The pane's stop: an error or the slow-start offer, either one in place of the view.
function stopShown() {
  return document.querySelector('.browser-panel__empty');
}

// The embed request's error for an HTTP answer, as api.js's responseError builds it.
function embedRefused(status) {
  return Object.assign(new Error(`API /browse/embed returned ${status}`), { status });
}

function serviceUnavailable() {
  return embedRefused(503);
}

async function flush() {
  await act(async () => {});
}

describe('BrowserPanel', () => {
  // The frames point at a live host: keep happy-dom from loading them, so
  // the tests decide when a frame has loaded.
  let iframeLoading;
  // The back-off spreads each retry by Math.random(); 0 keeps each at its whole delay.
  let random;
  beforeEach(() => {
    vi.useFakeTimers();
    random = vi.spyOn(Math, 'random').mockReturnValue(0);
    embedBrowser.mockReset();
    embedBrowser.mockResolvedValue(link());
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    iframeLoading = window.happyDOM.settings.disableIframePageLoading;
    window.happyDOM.settings.disableIframePageLoading = true;
  });
  afterEach(() => {
    random.mockRestore();
    vi.useRealTimers();
    delete document.visibilityState;
    window.happyDOM.settings.disableIframePageLoading = iframeLoading;
    for (const target of viewerTargets.splice(0)) {
      for (const [message] of target.postMessage.mock.calls) {
        expect(Object.keys(message).sort(), message.type).toEqual(PAYLOAD_KEYS[message.type]);
      }
    }
  });

  describe('starting state', () => {
    it('says where the view, what the person types and the page go, and that sign-ins stay', async () => {
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      const note = webPaneNote('Cowork');
      // One line under the pane, and the whole note behind it, closed until
      // the person opens it.
      const details = document.querySelector('details.browser-panel__note');
      expect(details).not.toBeNull();
      expect(details.open).toBe(false);
      expect(details.querySelector('summary')).toHaveTextContent(/^Learn what Cowork sees$/);
      expect(within(details).getByText(note)).toBeInTheDocument();
      expect(note).toMatch(/^What this pane shows and what you type here, passwords included, pass through Cloudflare and MindsDB's browser service on their way to and from the site\. /);
      expect(note).toContain("Cowork's page reads and screenshots go to the model provider that serves your turn.");
      // Settings' own lines, so the pane and Settings say the same.
      expect(note).toContain(`${WEB_JEV_LINE} ${WEB_TURN_END_LINE} ${WEB_SIGN_INS}`);
    });

    /* Settings names the organization's own decision model then, and so does
       the pane: Jev gets nothing of the browser's steps. */
    it("says what the organization's own decision model gets when it picks the steps, and names no Jev", async () => {
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" decisionsModel="own" onClose={() => {}} />);
      await flush();
      const details = document.querySelector('details.browser-panel__note');
      const note = webPaneNote('Cowork', { decisionsModel: 'own' });
      expect(within(details).getByText(note)).toBeInTheDocument();
      expect(note).toContain(`${OWN_DECISIONS_LINE} ${WEB_TURN_END_LINE} ${WEB_SIGN_INS}`);
      expect(details).not.toHaveTextContent(/Jev/);
    });

    it.each([['mindshub'], [null]])('says what Jev gets when the status names %s', async (decisionsModel) => {
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" decisionsModel={decisionsModel} onClose={() => {}} />);
      await flush();
      const details = document.querySelector('details.browser-panel__note');
      expect(details).toHaveTextContent(`${WEB_JEV_LINE} ${WEB_TURN_END_LINE}`);
      expect(details).not.toHaveTextContent(OWN_DECISIONS_LINE);
    });

    /* A failed first status read still offers the browser, before anything
       says which model picks its steps: the note names no one model then. */
    it('says what the model that picks the steps gets, naming neither, before the status has answered', async () => {
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" decisionsModel="unknown" onClose={() => {}} />);
      await flush();
      const details = document.querySelector('details.browser-panel__note');
      expect(details).toHaveTextContent(`${UNCONFIRMED_DECISIONS_LINE} ${WEB_TURN_END_LINE}`);
      expect(details).not.toHaveTextContent(WEB_JEV_LINE);
      expect(details).not.toHaveTextContent(OWN_DECISIONS_LINE);
    });

    it('passes on who holds the browser, from its own viewer only', async () => {
      const onControl = vi.fn();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} onControl={onControl} />);
      await flush();
      messageFrom({}, { type: 'browser-viewer-control', holder: 'human', reason: 'stranger' });
      expect(onControl).not.toHaveBeenCalled();
      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'human', reason: 'sign in to Kayak' });
      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'agent' });
      expect(onControl.mock.calls).toEqual([['human', 'sign in to Kayak', false], ['agent', '', false]]);
    });

    it('says when a hand-over comes back by itself', async () => {
      const onControl = vi.fn();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} onControl={onControl} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'human', reason: 'tick the policy box', watching: true });
      expect(onControl).toHaveBeenLastCalledWith('human', 'tick the policy box', true);
    });

    /* The viewer says it is ready before its connection says who holds the
       browser, and drops a hand-back until it knows the person does. */
    it("hands the card's Done, continue to its own viewer once it knows the person holds the browser, and only then", async () => {
      resetHandBack();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      const win = frameWindow();
      // Not there yet: the hand-back waits for the viewer.
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      let back = false;
      void handedBack('t-abc').then(() => { back = true; });
      messageFrom(win, { type: 'browser-viewer-ready' });
      await flush();
      expect(win.postMessage).not.toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      expect(back).toBe(false);
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      await flush();
      expect(win.postMessage).toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      expect(back).toBe(true);
      win.postMessage.mockClear();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('sent');
      expect(win.postMessage).toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      // Another browser's hand-back never reaches this viewer.
      win.postMessage.mockClear();
      expect(await handBackBrowser('t-other', { desktop: false })).toBe('waiting');
      expect(win.postMessage).not.toHaveBeenCalled();
      resetHandBack();
    });

    it('settles a waiting hand-back when the viewer says the browser is back with the agent', async () => {
      resetHandBack();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      const win = frameWindow();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      let back = false;
      void handedBack('t-abc').then(() => { back = true; });
      // The watch handed it back before the viewer connected: nothing is left to send.
      messageFrom(win, { type: 'browser-viewer-control', holder: 'agent' });
      await flush();
      expect(back).toBe(true);
      expect(win.postMessage).not.toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      // A Done asked for now has nothing to hand back, and nothing waits:
      // Anton's next hand-over doesn't get it.
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('sent');
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'enter the code' });
      await flush();
      expect(win.postMessage).not.toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      resetHandBack();
    });

    it("holds a hand-back from a viewer that closed or reloaded until the new one says who holds the browser", async () => {
      resetHandBack();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      const win = frameWindow();
      messageFrom(win, { type: 'browser-viewer-ready' });
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      // The viewer loads again: until it says who holds the browser, it would drop a Done.
      messageFrom(win, { type: 'browser-viewer-ready' });
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      expect(win.postMessage).not.toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      await flush();
      expect(win.postMessage).toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      // A viewer whose connection closed runs no Done either.
      win.postMessage.mockClear();
      messageFrom(win, { type: 'browser-viewer-closed', code: 4401 });
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      expect(win.postMessage).not.toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      resetHandBack();
    });

    /* With the pane closed, the hand-over card's Done, continue opens it and
       waits for its viewer. A pane that gets no viewer ends that wait, so
       the card isn't left busy and nothing is left to hand back a later
       hand-over. */
    it('ends a waiting hand-back when the browser gives the pane no link', async () => {
      resetHandBack();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      const end = handedBack('t-abc');
      embedBrowser.mockRejectedValue(new Error('No such browser.'));
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      await expect(end).resolves.toBe('unreachable');
      // Nothing left waiting: handedBack answers at once.
      await expect(handedBack('t-abc')).resolves.toBe('sent');
      resetHandBack();
    });

    it.each([4503, 4429])('ends a waiting hand-back when the viewer stops on %s', async (code) => {
      resetHandBack();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      const win = frameWindow();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      const end = handedBack('t-abc');
      messageFrom(win, { type: 'browser-viewer-closed', code });
      await flush();
      await expect(end).resolves.toBe('unreachable');
      await expect(handedBack('t-abc')).resolves.toBe('sent');
      resetHandBack();
    });

    /* An edge error page, or the router's starting page while it reloads,
       loads the frame and posts nothing: the starting clock running out
       ends the wait, as a viewer that stopped does. */
    it('ends a waiting hand-back when the viewer never comes in time', async () => {
      resetHandBack();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      let end = null;
      void handedBack('t-abc').then((value) => { end = value; });
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      const win = frameWindow();
      fireEvent.load(screen.getByTitle('Browser mode'));
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS - 1); });
      await flush();
      expect(end).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      await flush();
      expect(end).toBe('unreachable');
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      // A viewer that comes after that runs no Done: a later hand-over isn't handed back by it.
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      await flush();
      expect(win.postMessage).not.toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      resetHandBack();
    });

    /* A pane slow for one browser that then shows another starts that one's
       clock over, and its wait goes on. */
    it("keeps another browser's waiting hand-back when the pane was slow before it showed that browser", async () => {
      resetHandBack();
      const { rerender } = render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      expect(await handBackBrowser('t-next', { desktop: false })).toBe('waiting');
      let end = null;
      void handedBack('t-next').then((value) => { end = value; });
      embedBrowser.mockResolvedValue({ ...link(2), session_id: 't-next', view_url: `${window.location.origin}/browser/sessions/t-next/view?et=tok2` });
      rerender(<BrowserPanel sessionId="t-next" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      expect(end).toBeNull();
      const win = frameWindow();
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      await flush();
      expect(win.postMessage).toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      expect(end).toBe('sent');
      resetHandBack();
    });

    it('keeps a waiting hand-back while the pane asks for a new viewer', async () => {
      resetHandBack();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      let end = null;
      void handedBack('t-abc').then((value) => { end = value; });
      // A first quick close mints again rather than stopping.
      embedBrowser.mockResolvedValue(link(2));
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 4401 });
      await flush();
      expect(end).toBeNull();
      const win = frameWindow();
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      await flush();
      expect(win.postMessage).toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      expect(end).toBe('sent');
      resetHandBack();
    });

    /* A hand-back asked for after the pane gave up on its viewer: nothing
       would end it, so the hand-over card's request to show the browser
       (`retrySignal`) asks again, as Try again does. */
    it('asks a slow pane again for a hand-back, and ends the wait if the viewer still never comes', async () => {
      resetHandBack();
      const { rerender } = render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      let end = null;
      void handedBack('t-abc').then((value) => { end = value; });
      expect(embedBrowser).toHaveBeenCalledTimes(1);
      rerender(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} retrySignal={1} />);
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('Your browser is taking longer than usual')).toBeNull();
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS - 1); });
      await flush();
      expect(end).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      await flush();
      expect(end).toBe('unreachable');
      resetHandBack();
    });

    it('asks a stopped pane again for a hand-back, and ends the wait at once if the browser gives no link', async () => {
      resetHandBack();
      const { rerender } = render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 4503 });
      await flush();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      let end = null;
      void handedBack('t-abc').then((value) => { end = value; });
      embedBrowser.mockRejectedValue(new Error('No such browser.'));
      rerender(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} retrySignal={1} />);
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(end).toBe('unreachable');
      resetHandBack();
    });

    it('mints nothing more for a hand-back when the pane has not given up', async () => {
      const { rerender } = render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} retrySignal={3} />);
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(1);
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      rerender(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} retrySignal={4} />);
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(1);
    });

    it('mints nothing for a hand-back once a viewer that was slow to start says it is ready', async () => {
      const { rerender } = render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      // Its socket still waits on the browser: ready with a port, not yet live.
      fromViewer(DROP_READY, fakePort());
      expect(stopShown()).toBeNull();
      rerender(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} retrySignal={1} />);
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(1);
    });

    it('covers a blank tab with the start page, and gets out of the way once a page opens', async () => {
      const onSend = vi.fn();
      const onOpenUrl = vi.fn(async () => {});
      render(<BrowserPanel sessionId="t-abc" agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={onSend} onOpenUrl={onOpenUrl} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await flush();
      const field = screen.getByLabelText('What to look up');
      fireEvent.change(field, { target: { value: 'flights to Lisbon' } });
      fireEvent.submit(field.closest('form'));
      expect(onSend).toHaveBeenCalledWith('Search the web in the browser for: flights to Lisbon');
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://www.kayak.com/' });
      await flush();
      // It fades out over the page, then goes.
      expect(screen.getByLabelText('What to look up').closest('.browser-panel__blank-over')).toHaveClass('is-leaving');
      await act(async () => { vi.advanceTimersByTime(START_FADE_MS); });
      expect(screen.queryByLabelText('What to look up')).toBeNull();
      expect(isBlankPage('chrome://newtab/')).toBe(true);
      expect(isBlankPage('https://example.com/')).toBe(false);
    });

    it('opened blank, shows the start page at once and keeps the same one through the swap to the viewer', async () => {
      const onSend = vi.fn();
      const { rerender } = render(<BrowserPanel sessionId={null} startBlank agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={onSend} />);
      await flush();
      expect(screen.getByRole('status', { name: 'Opening your browser' })).toBeInTheDocument();
      expect(embedBrowser).not.toHaveBeenCalled();
      const field = screen.getByLabelText('What to look up');
      fireEvent.change(field, { target: { value: 'half typed' } });

      rerender(<BrowserPanel sessionId="t-abc" startBlank agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={onSend} />);
      await flush();
      expect(embedBrowser).toHaveBeenCalledWith('t-abc');
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      await flush();
      // Ready before it says its address: still the blank tab, and the same field.
      expect(screen.queryByRole('status', { name: 'Opening your browser' })).toBeNull();
      expect(screen.getByLabelText('What to look up')).toBe(field);
      expect(field.value).toBe('half typed');
    });

    it("puts a question typed in the viewer's address bar in the composer, never sends it, and hears its own frame only", async () => {
      const onSend = vi.fn();
      const onDraft = vi.fn();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Anton" onClose={() => {}} onSend={onSend} onDraft={onDraft} />);
      await flush();
      messageFrom({}, { type: 'browser-viewer-ask', text: 'stranger' });
      messageFrom(frameWindow(), { type: 'browser-viewer-ask', text: '  ' });
      messageFrom(frameWindow(), { type: 'browser-viewer-ask', text: 'cheap flights to Lisbon' });
      expect(onDraft.mock.calls).toEqual([['Search the web in the browser for: cheap flights to Lisbon']]);
      expect(onSend).not.toHaveBeenCalled();
    });

    it("frames the link in the router's own embed answer", async () => {
      // cowork-server's fixture, on this page's origin: the pane reads the
      // fields the router sends, ticket_expires_at and lease_expires_at.
      const { body } = embedAnswer.examples['a viewer link'];
      const fromThisApp = body.view_url.replace(new URL(body.view_url).origin, window.location.origin);
      embedBrowser.mockResolvedValue({ ...body, view_url: fromThisApp });
      render(<BrowserPanel sessionId={body.session_id} onClose={() => {}} />);
      await flush();
      expect(embedBrowser).toHaveBeenCalledWith(body.session_id);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', fromThisApp);
      expect(screen.queryByText('The browser returned an unexpected address.')).toBeNull();
    });

    it("frames no viewer for another session than the pane's own", async () => {
      embedBrowser.mockResolvedValue({
        ...link(),
        session_id: 't-other',
        view_url: `${window.location.origin}/browser/sessions/t-other/view?et=tok`,
      });
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      expect(embedBrowser).toHaveBeenCalledWith('t-abc');
      expect(screen.queryByTitle('Browser mode')).toBeNull();
      expect(screen.getByText("The browser isn't reachable")).toBeInTheDocument();
      expect(screen.getByText('The browser returned an unexpected address.')).toBeInTheDocument();
    });

    it('mints a link on open and says the browser is starting until the viewer says it is ready', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      await flush();
      expect(embedBrowser).toHaveBeenCalledWith('t-abc');
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}1`);
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('keeps waiting through a frame load with no viewer, then offers to try again', async () => {
      /* The router's starting page while it reloads, or an edge error page:
         each loads the frame and never says it is ready. */
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      fireEvent.load(screen.getByTitle('Browser mode'));
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      expect(embedBrowser).toHaveBeenCalledTimes(1);
    });

    it("ignores a ready message that isn't from its own frame", async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      frameWindow();
      messageFrom({ postMessage: vi.fn() }, { type: 'browser-viewer-ready' });
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
    });

    it('offers to try again when the browser takes too long, and retrying starts over', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS - 1); });
      expect(screen.queryByText(/taking longer than usual/)).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();

      embedBrowser.mockResolvedValue(link(2));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}2`);
      expect(screen.getByText('Starting your browser…')).toBeInTheDocument();
      // The person's retry starts the clock over.
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS - 1); });
      expect(screen.queryByText(/taking longer than usual/)).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
    });

    it('shows the error, not the starting state, when the mint fails', async () => {
      embedBrowser.mockRejectedValue(new Error('No capacity right now.'));
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      expect(screen.getByText('No capacity right now.')).toBeInTheDocument();
      expect(screen.queryByText('Starting your browser…')).toBeNull();
    });

    it('refuses a minted link with no redeem-by time', async () => {
      embedBrowser.mockResolvedValue({ ...link(), ticket_expires_at: 0 });
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      expect(screen.queryByTitle('Browser mode')).toBeNull();
      expect(screen.getByText('The browser returned an unexpected address.')).toBeInTheDocument();
    });
  });

  describe('the hint', () => {
    const AGENT_USING = 'Cowork is using it. Take over to use it yourself.';

    it("the web pane's hint names Take over and follows who holds the browser", async () => {
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      expect(screen.getByText(AGENT_USING)).toBeInTheDocument();

      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://www.kayak.com/flights' });
      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      expect(screen.getByText('Your turn on www.kayak.com: sign in. Click Done to hand it back to Cowork.')).toBeInTheDocument();
      expect(screen.queryByText(/Click in it to take over/)).toBeNull();

      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'agent' });
      expect(screen.getByText(AGENT_USING)).toBeInTheDocument();
    });

    it("the web pane's hint says a hand-over that comes back by itself does, as the desktop's says", async () => {
      render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://shop.example.test/cart' });
      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'human', reason: 'Tick the policy box', watching: true });
      expect(screen.getByText("Your turn on shop.example.test: Tick the policy box. Cowork carries on by itself once it's done — or click Done.")).toBeInTheDocument();

      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'human', reason: 'Tick the policy box' });
      expect(screen.getByText('Your turn on shop.example.test: Tick the policy box. Click Done to hand it back to Cowork.')).toBeInTheDocument();
    });

    it('starts another session with the agent holding the browser', async () => {
      const { rerender } = render(<BrowserPanel sessionId="t-abc" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'human', reason: '' });
      expect(screen.getByText('Your turn on a new tab. Click Done to hand it back to Cowork.')).toBeInTheDocument();

      embedBrowser.mockResolvedValue({ ...link(), session_id: 't-def', view_url: `${window.location.origin}/browser/sessions/t-def/view?et=tok` });
      rerender(<BrowserPanel sessionId="t-def" agentLabel="Cowork" onClose={() => {}} />);
      await flush();
      expect(embedBrowser).toHaveBeenLastCalledWith('t-def');
      expect(screen.getByText(AGENT_USING)).toBeInTheDocument();
    });
  });

  describe('the frame', () => {
    it('is sandboxed without allow-same-origin', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('sandbox', 'allow-forms allow-scripts');
    });

    it('delegates no permission to the viewer, and sends it no referrer', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      const frame = screen.getByTitle('Browser mode');
      // No allow attribute: no clipboard or any other permission reaches the viewer.
      expect(frame).not.toHaveAttribute('allow');
      expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
    });

    it('sends the theme to the frame\'s own window when it loads and when the viewer asks', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      const win = frameWindow();
      fireEvent.load(screen.getByTitle('Browser mode'));
      expect(win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'browser-theme' }), '*');
      win.postMessage.mockClear();
      messageFrom(win, { type: 'browser-viewer-ready' });
      expect(win.postMessage).toHaveBeenCalledTimes(1);
    });

    it('offers no way to open the viewer link in a window', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      expect(screen.queryByRole('button', { name: /open browser in a window/i })).toBeNull();
    });
  });

  describe('the keyboard', () => {
    /* The page's body holds the keyboard after a mouse click anywhere in the
       app (App.jsx drops a clicked button's focus) and when the pane opens by
       itself: Escape, Tab and Enter there are the app's. */
    it('leaves the keyboard on the page body for a viewer the pane opened by itself, so Escape there still closes the pane', async () => {
      const onClose = vi.fn();
      render(<BrowserPanel sessionId="t-abc" onClose={onClose} />);
      await flush();
      expect(document.activeElement).toBe(document.body);
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-live' });
      expect(document.activeElement).toBe(document.body);
      expect(port.postMessage).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('gives the keyboard to a viewer the person clicked into as it loaded', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      const frame = screen.getByTitle('Browser mode');
      frame.focus();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      expect(document.activeElement).toBe(frame);
      expect(port.postMessage).toHaveBeenCalledWith({ type: 'browser-viewer-focus' });
    });

    it('gives the keyboard from the page body to the viewer once the person holds the browser', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-live' });
      expect(document.activeElement).toBe(document.body);

      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      expect(document.activeElement).toBe(screen.getByTitle('Browser mode'));
      expect(port.postMessage.mock.calls).toEqual([[{ type: 'browser-viewer-focus' }]]);
    });

    it.each(['Reload browser view', 'Try again'])('gives the keyboard from the page body to the viewer the person asked for with %s', async (button) => {
      // Try again answers a link that failed; Reload, a viewer that is there.
      if (button === 'Try again') embedBrowser.mockRejectedValueOnce(serviceUnavailable());
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      if (button === 'Reload browser view') fromViewer(DROP_READY, fakePort());
      expect(document.activeElement).toBe(document.body);
      embedBrowser.mockResolvedValue(link(2));
      const asked = screen.getByRole('button', { name: button });
      asked.focus();
      await act(async () => { fireEvent.click(asked); });
      // The app drops a clicked button's focus after a mouse click: the keyboard rests on the body.
      asked.blur();
      expect(document.activeElement).toBe(document.body);
      const fresh = screen.getByTitle('Browser mode');
      expect(fresh).toHaveAttribute('src', `${VIEW}2`);

      const port = fakePort();
      fromViewer(DROP_READY, port);
      expect(document.activeElement).toBe(fresh);
      expect(port.postMessage).toHaveBeenCalledWith({ type: 'browser-viewer-focus' });
    });

    it.each(['Reload browser view', 'Try again'])('gives the keyboard to the viewer the person asked for with %s pressed from the keyboard', async (button) => {
      if (button === 'Try again') embedBrowser.mockRejectedValueOnce(serviceUnavailable());
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      if (button === 'Reload browser view') fromViewer(DROP_READY, fakePort());
      embedBrowser.mockResolvedValue(link(2));
      const asked = screen.getByRole('button', { name: button });
      // Enter or Space on a focused button clicks it, and the app leaves its focus in place.
      asked.focus();
      await act(async () => { fireEvent.click(asked); });
      const fresh = screen.getByTitle('Browser mode');
      expect(fresh).toHaveAttribute('src', `${VIEW}2`);

      const port = fakePort();
      fromViewer(DROP_READY, port);
      expect(document.activeElement).toBe(fresh);
      expect(port.postMessage).toHaveBeenCalledWith({ type: 'browser-viewer-focus' });
    });

    it('takes no focus from a focused button outside the pane', async () => {
      render(<><button type="button">Elsewhere</button><BrowserPanel sessionId="t-abc" onClose={() => {}} /></>);
      await flush();
      const button = screen.getByRole('button', { name: 'Elsewhere' });
      button.focus();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      expect(document.activeElement).toBe(button);
      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it('takes no focus for a ready with no port', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      expect(document.activeElement).toBe(document.body);
    });

    it('takes no focus from a field the person types in', async () => {
      render(<><textarea aria-label="Message" /><BrowserPanel sessionId="t-abc" onClose={() => {}} /></>);
      await flush();
      const field = screen.getByLabelText('Message');
      field.focus();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      expect(document.activeElement).toBe(field);
      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it('takes no focus while the start page covers the viewer, and gives it once a page opens in a pane the person opened blank', async () => {
      render(<BrowserPanel sessionId="t-abc" startBlank agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={vi.fn()} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await flush();
      expect(document.activeElement).toBe(document.body);
      expect(port.postMessage).not.toHaveBeenCalled();

      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://www.kayak.com/' });
      await flush();
      expect(document.activeElement).toBe(screen.getByTitle('Browser mode'));
      expect(port.postMessage.mock.calls).toEqual([[{ type: 'browser-viewer-focus' }]]);
    });

    it('takes no keyboard from the page body when a page opens over the start page of a pane the person did not open blank', async () => {
      render(<BrowserPanel sessionId="t-abc" agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={vi.fn()} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await flush();
      expect(screen.getByLabelText('What to look up')).toBeInTheDocument();

      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://www.kayak.com/' });
      await act(async () => { vi.advanceTimersByTime(START_FADE_MS); });
      expect(document.activeElement).toBe(document.body);
      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it('gives the keyboard to the page the person searched for from the start page, even from the page body', async () => {
      const onSend = vi.fn();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={onSend} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await flush();
      const field = screen.getByLabelText('What to look up');
      field.focus();
      fireEvent.change(field, { target: { value: 'flights to Lisbon' } });
      // They send with the mouse: the app drops the Go button's focus as the click lands (App.jsx).
      field.blur();
      fireEvent.submit(field.closest('form'));
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(document.body);

      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://www.kayak.com/' });
      await flush();
      expect(document.activeElement).toBe(screen.getByTitle('Browser mode'));
      expect(port.postMessage.mock.calls).toEqual([[{ type: 'browser-viewer-focus' }]]);
    });

    it("leaves the keyboard in the start page's field while the person types in it, and gives it once they sent it", async () => {
      const onSend = vi.fn();
      render(<BrowserPanel sessionId="t-abc" startBlank agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={onSend} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await flush();
      const field = screen.getByLabelText('What to look up');
      field.focus();
      fireEvent.change(field, { target: { value: 'half typed' } });

      // A page opens while they type: the rest of their keys stay in the field.
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://other.example/form' });
      await flush();
      expect(document.activeElement).toBe(field);
      expect(port.postMessage).not.toHaveBeenCalled();

      // Back to a blank tab, then they send: the field turns off, and the next page gets the keyboard.
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await act(async () => { vi.advanceTimersByTime(START_FADE_MS); });
      const again = screen.getByLabelText('What to look up');
      again.focus();
      fireEvent.change(again, { target: { value: 'flights to Lisbon' } });
      fireEvent.submit(again.closest('form'));
      expect(onSend).toHaveBeenCalledTimes(1);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://www.kayak.com/' });
      await flush();
      expect(document.activeElement).toBe(screen.getByTitle('Browser mode'));
      expect(port.postMessage.mock.calls).toEqual([[{ type: 'browser-viewer-focus' }]]);
    });

    it("gives the keyboard to the page the person asked for with the start page's send button pressed from the keyboard", async () => {
      const onSend = vi.fn();
      render(<BrowserPanel sessionId="t-abc" startBlank agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={onSend} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await act(async () => { vi.advanceTimersByTime(START_FADE_MS); });
      const field = screen.getByLabelText('What to look up');
      fireEvent.change(field, { target: { value: 'flights to Lisbon' } });
      const form = field.closest('form');
      const go = within(form).getByRole('button', { name: 'Go' });
      go.focus();
      fireEvent.submit(form);
      expect(onSend).toHaveBeenCalledTimes(1);

      // In happy-dom the send button keeps the keyboard and turns off while the page opens.
      expect(document.activeElement).toBe(go);
      expect(go).toBeDisabled();

      // The page they asked for opens: the keyboard moves from the button into the viewer.
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://www.kayak.com/' });
      await flush();
      expect(document.activeElement).toBe(screen.getByTitle('Browser mode'));
      expect(port.postMessage.mock.calls).toEqual([[{ type: 'browser-viewer-focus' }]]);
    });

    it("gives the keyboard to the page the person asked for with the start page's send button in a pane they did not open blank, once the button drops it on the page body", async () => {
      const onSend = vi.fn();
      render(<BrowserPanel sessionId="t-abc" agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={onSend} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await flush();
      const field = screen.getByLabelText('What to look up');
      field.focus();
      fireEvent.change(field, { target: { value: 'flights to Lisbon' } });
      const form = field.closest('form');
      const go = within(form).getByRole('button', { name: 'Go' });
      go.focus();
      fireEvent.submit(form);
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(go).toBeDisabled();

      /* Chrome moves the keyboard off a control that turns off, onto the page
         body, within a moment of the send. happy-dom keeps it on the button
         and won't blur a disabled control, so the test moves it. */
      document.body.focus();
      expect(document.activeElement).toBe(document.body);

      // The page they asked for opens: the keyboard goes from the body into the viewer.
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://www.kayak.com/' });
      await flush();
      expect(document.activeElement).toBe(screen.getByTitle('Browser mode'));
      expect(port.postMessage.mock.calls).toEqual([[{ type: 'browser-viewer-focus' }]]);
    });

    it('leaves the keyboard on the page body once the start page the person typed in has faded out, so the rest of their search reaches no site', async () => {
      render(<BrowserPanel sessionId="t-abc" startBlank agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={vi.fn()} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await flush();
      const field = screen.getByLabelText('What to look up');
      field.focus();
      fireEvent.change(field, { target: { value: 'half typed' } });

      // The agent opens a page: the field keeps the keyboard while the start page fades.
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://other.example/form' });
      await flush();
      expect(document.activeElement).toBe(field);
      expect(port.postMessage).not.toHaveBeenCalled();

      // The start page goes, and the field with it: the keyboard falls to the page's body and stays there.
      await act(async () => { vi.advanceTimersByTime(START_FADE_MS); });
      expect(screen.queryByLabelText('What to look up')).toBeNull();
      expect(document.activeElement).toBe(document.body);
      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it('takes no keyboard while the tab is hidden', async () => {
      render(<BrowserPanel sessionId="t-abc" startBlank agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={vi.fn()} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await flush();
      setVisibility('hidden');
      // The viewer posted this before the pause reached it.
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://other.example/form' });
      await flush();
      expect(document.activeElement).toBe(document.body);
      expect(port.postMessage.mock.calls).toEqual([[{ type: 'browser-viewer-pause' }]]);
    });

    it('takes a port only from the first ready in a frame, so a later document in it draws no ticket and its close reloads the frame', async () => {
      const { frame, port } = await liveViewer();
      fireEvent.load(frame);
      const later = fakePort();
      fromViewer(DROP_READY, later);
      // The first document's port goes with it, and the later one is refused.
      expect(port.close).toHaveBeenCalledTimes(1);
      expect(later.close).toHaveBeenCalledTimes(1);
      fromViewer(DROP_LIVE, later);

      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, later);
      await flush();
      const tickets = (p) => p.postMessage.mock.calls.filter(([m]) => m?.type === 'browser-viewer-ticket');
      expect(tickets(later)).toEqual([]);
      expect(tickets(port)).toEqual([]);
      expect(screen.getByTitle('Browser mode')).not.toBe(frame);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}2`);
    });

    it('keeps the port open while its frame stays, and closes it when the frame goes', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      const port = fakePort();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' }, [port]);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'https://www.kayak.com/' });
      await flush();
      expect(port.close).not.toHaveBeenCalled();

      // No browser slot is free: the pane stops and drops the frame.
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 4503 });
      await flush();
      expect(screen.queryByTitle('Browser mode')).toBeNull();
      expect(port.close).toHaveBeenCalledTimes(1);
    });
  });

  describe('fresh links', () => {
    it('never mints on a timer for a frame whose page gave no port', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      await act(async () => { vi.advanceTimersByTime(2 * 60 * 60_000); });
      expect(embedBrowser).toHaveBeenCalledTimes(1);
    });

    it('drops the frame while the tab is hidden, and mints a new link when it is visible again', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      setVisibility('hidden');
      expect(screen.queryByTitle('Browser mode')).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
      expect(embedBrowser).toHaveBeenCalledTimes(1);

      embedBrowser.mockResolvedValue(link(2));
      setVisibility('visible');
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}2`);
    });

    it('opens no frame for a link that arrives after the tab hid', async () => {
      let resolve;
      embedBrowser.mockReturnValue(new Promise((r) => { resolve = r; }));
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      setVisibility('hidden');
      await act(async () => { resolve(link()); });
      expect(screen.queryByTitle('Browser mode')).toBeNull();
    });

    it('mints nothing while opened in a hidden tab, until it is visible', async () => {
      visibility = 'hidden';
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      expect(embedBrowser).not.toHaveBeenCalled();
      setVisibility('visible');
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(1);
    });

    it('mints a new link when the network comes back', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      embedBrowser.mockResolvedValue(link(2));
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}2`);
    });

    /* The router's refusal pages post 4401, 4504, 4502 and 4500; the viewer
       posts its socket's own code. The pane re-mints on any of them. */
    it.each([4401, 4504, 4502, 4500, 4999, undefined])(
      'mints a new link when its own viewer reports a close (code %s), and ignores other windows',
      async (code) => {
        render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
        await flush();
        const win = frameWindow();
        messageFrom({ postMessage: vi.fn() }, { type: 'browser-viewer-closed', code });
        messageFrom(null, { type: 'browser-viewer-closed', code });
        await flush();
        expect(embedBrowser).toHaveBeenCalledTimes(1);

        embedBrowser.mockResolvedValue(link(2));
        act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
        messageFrom(win, { type: 'browser-viewer-closed', code });
        await flush();
        expect(embedBrowser).toHaveBeenCalledTimes(2);
        expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}2`);
      },
    );

    it("waits for the new frame's own ready after a re-mint", async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      expect(screen.queryByRole('status')).toBeNull();

      // The viewer's lease ends.
      embedBrowser.mockResolvedValue(link(2));
      act(() => { vi.advanceTimersByTime(15 * 60_000); });
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 4401 });
      await flush();
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}2`);
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('stops after two slow refusals in a row before the viewer is ready', async () => {
      /* A refusal page that comes 10 s or more after its link, such as a 502
         after a hung pod check, is still a failed open. */
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      embedBrowser.mockResolvedValue(link(2));
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS + 1); });
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 4502 });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);

      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS + 1); });
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 4502 });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.queryByTitle('Browser mode')).toBeNull();
      expect(screen.getByText("The browser isn't reachable")).toBeInTheDocument();
      expect(screen.getByText('The browser view keeps closing. Try again in a moment.')).toBeInTheDocument();
    });

    it('keeps the starting clock running across the new links a close brings', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      embedBrowser.mockResolvedValue(link(2));
      act(() => { vi.advanceTimersByTime(60_000); });
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 4401 });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS - 60_000); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();

      // The network coming back starts it over.
      embedBrowser.mockResolvedValue(link(3));
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS - 1); });
      expect(screen.queryByText(/taking longer than usual/)).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
    });

    it("mints again, counting nothing, when the starting page's own link lapses", async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();

      // The starting page posts 4401 as its ticket is about to run out.
      embedBrowser.mockResolvedValue(link(2));
      act(() => { vi.advanceTimersByTime(115_000 - STARTING_TIMEOUT_MS); });
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 4401 });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}2`);
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();

      // The lapse counted nothing: one quick refusal after it still re-mints.
      embedBrowser.mockResolvedValue(link(3));
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 4502 });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(3);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}3`);

      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      expect(screen.queryByRole('status')).toBeNull();
    });

    it.each([
      [4503, 'No browser is free', 'Every browser is busy right now. Try again in a few minutes.'],
      [4429, 'Your browser is full', 'Your browser already has 4 tasks open.'],
    ])('says why on %s and mints nothing on its own, until the person, the tab or the network asks', async (code, title, line) => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(1);
      expect(screen.queryByTitle('Browser mode')).toBeNull();
      // The browser is reachable, just full: the title says which.
      expect(screen.getByText(title)).toBeInTheDocument();
      expect(screen.queryByText("The browser isn't reachable")).toBeNull();
      expect(screen.getByText(line)).toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
      expect(embedBrowser).toHaveBeenCalledTimes(1);

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByTitle('Browser mode')).toBeInTheDocument();

      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(embedBrowser).toHaveBeenCalledTimes(3);

      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code });
      await flush();
      setVisibility('hidden');
      setVisibility('visible');
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(4);
      expect(screen.getByTitle('Browser mode')).toBeInTheDocument();
    });

    it('stops asking after a second quick close in a row, until the person tries again', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 1006 });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 1006 });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByText(/keeps closing/)).toBeInTheDocument();

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
      expect(embedBrowser).toHaveBeenCalledTimes(3);
      expect(screen.getByTitle('Browser mode')).toBeInTheDocument();
    });
  });

  describe('a dropped connection', () => {
    it("follows the browser service's drop sequence", () => {
      expect(DROP.map((step) => [step.from, step.message.type])).toEqual([
        ['viewer', 'browser-viewer-ready'],
        ['viewer', 'browser-viewer-live'],
        ['viewer', 'browser-viewer-closed'],
        ['pane', 'browser-viewer-ticket'],
        ['viewer', 'browser-viewer-live'],
      ]);
      expect(DROP_READY.carries_port).toBe(viewerMessages.ready_carries_port);
    });

    it('keeps its frame and the keyboard through a dropped connection, and hands the viewer a fresh ticket in place', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ ...DROP_TICKET.message, ticket: 'tok2' });
      fromViewer(DROP_LIVE_AGAIN, port);
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(frame).toHaveAttribute('src', `${VIEW}1`);
      expect(document.activeElement).toBe(frame);
      expect(screen.queryByRole('status')).toBeNull();
      expect(ticketsOnWindow()).toEqual([]);
    });

    it('keeps the frame through a network drop and relinks when the network comes back', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(stopShown()).toBeNull();
      expect(screen.getByTitle('Browser mode')).toBe(frame);

      embedBrowser.mockResolvedValue(link(2));
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(frame).toHaveAttribute('src', `${VIEW}1`);
      expect(stopShown()).toBeNull();
    });

    /* A viewer with no socket drops a Done: the card's Done, continue waits
       until the fresh ticket's hello says again who holds the browser. */
    it("holds a hand-back through a dropped connection until the viewer's next socket says who holds the browser", async () => {
      resetHandBack();
      const { frame, port } = await liveViewer();
      const win = frameWindow();
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      expect(win.postMessage).not.toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      fromViewer(DROP_LIVE_AGAIN, port);
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      await flush();
      expect(win.postMessage).toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      resetHandBack();
    });

    it('covers the kept frame with the starting spinner once a reconnect outlasts RECONNECT_QUIET_MS, offers to try again STARTING_TIMEOUT_MS later, and shows the view again once it is live', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });

      // The ticket handed in place waits on a browser that is starting again.
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS - 1); });
      expect(screen.queryByRole('status')).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS - 1); });
      expect(screen.queryByText(/taking longer than usual/)).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(document.activeElement).toBe(frame);

      fromViewer(DROP_LIVE_AGAIN, port);
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.getByTitle('Browser mode')).toBe(frame);

      // The next drop starts over: the spinner, not the notice.
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(3));
      fromViewer(DROP_CLOSED, port);
      await flush();
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS); });
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      expect(stopShown()).toBeNull();
    });

    /* The frame the reconnect reloads says ready before its socket is live:
       the reconnect is still under way, so its notice and Try again stay. */
    it.each([
      ['closes at its deadline', async (port) => {
        act(() => { vi.advanceTimersByTime(105_000 - RECONNECT_QUIET_MS - STARTING_TIMEOUT_MS); });
        fromViewer(DROP_CLOSED, port);
        await flush();
      }],
      ['neither goes live nor closes in time', async () => {
        await act(async () => { vi.advanceTimersByTime(RELINK_WAIT_MS - RECONNECT_QUIET_MS - STARTING_TIMEOUT_MS); });
      }],
    ])('keeps the slow notice of a reconnect in place through the ready of the frame it reloads when the ticket %s, until that viewer is live', async (_, failTicket) => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS); });
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();

      embedBrowser.mockResolvedValue(link(3));
      await failTicket(port);
      const fresh = screen.getByTitle('Browser mode');
      expect(fresh).not.toBe(frame);
      expect(fresh).toHaveAttribute('src', `${VIEW}3`);

      // The fresh viewer loads, and its socket waits on the browser.
      const freshPort = fakePort();
      fromViewer(DROP_READY, freshPort);
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();

      fromViewer(DROP_LIVE, freshPort);
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.getByTitle('Browser mode')).toBe(fresh);
    });

    /* The person's Try again after the pane stopped loads a fresh frame,
       whose viewer can say ready while its stream waits on a browser that
       hangs. The pane covers it as it covers a reconnect in place. */
    it('covers a fresh frame whose viewer is ready but not live once RECONNECT_QUIET_MS passes, offers to try again STARTING_TIMEOUT_MS later, and shows the view once it is live', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      fromViewer(DROP_READY, fakePort());
      act(() => { vi.advanceTimersByTime(15_000); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, null);
      await flush();
      fromViewer(DROP_READY, fakePort());
      act(() => { vi.advanceTimersByTime(15_000); });
      fromViewer(DROP_CLOSED, null);
      await flush();
      expect(screen.getByText('The browser view keeps closing. Try again in a moment.')).toBeInTheDocument();

      embedBrowser.mockResolvedValue(link(3));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
      const fresh = screen.getByTitle('Browser mode');
      expect(fresh).toHaveAttribute('src', `${VIEW}3`);
      const port = fakePort();
      fromViewer(DROP_READY, port);
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS - 1); });
      expect(screen.queryByRole('status')).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS - 1); });
      expect(screen.queryByText(/taking longer than usual/)).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      expect(screen.getByTitle('Browser mode')).toBe(fresh);

      fromViewer(DROP_LIVE, port);
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.getByTitle('Browser mode')).toBe(fresh);
    });

    it('never covers a viewer that goes live within RECONNECT_QUIET_MS of its ready, nor one whose page gave no port', async () => {
      const { unmount } = render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      const port = fakePort();
      fromViewer(DROP_READY, port);
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS - 1); });
      fromViewer(DROP_LIVE, port);
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS + STARTING_TIMEOUT_MS); });
      expect(screen.queryByRole('status')).toBeNull();
      unmount();

      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS + STARTING_TIMEOUT_MS); });
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('leaves the start page usable, with nothing over it, while the viewer under it reconnects in place', async () => {
      render(<BrowserPanel sessionId="t-abc" agentLabel="Anton" onClose={() => {}} taskKey="t" onSend={vi.fn()} />);
      await flush();
      const port = fakePort();
      fromViewer(DROP_READY, port);
      fromViewer(DROP_LIVE, port);
      messageFrom(frameWindow(), { type: 'browser-viewer-url', url: 'about:blank' });
      await flush();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS); });
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.getByLabelText('What to look up')).toBeEnabled();
    });

    /* The kept viewer goes live or closes, and the reconnect's own end stops
       a hand-back that waits for it: the slow notice doesn't. */
    it("keeps a waiting hand-back through the slow notice of a reconnect in place, and hands it to the viewer once its next socket says who holds the browser", async () => {
      resetHandBack();
      const { port } = await liveViewer();
      const win = frameWindow();
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      let end = null;
      void handedBack('t-abc').then((value) => { end = value; });
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS); });
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      await flush();
      expect(end).toBeNull();

      fromViewer(DROP_LIVE_AGAIN, port);
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      await flush();
      expect(win.postMessage).toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      expect(end).toBe('sent');
      resetHandBack();
    });

    it('relinks after a router restart whose link fetch fails once', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValueOnce(serviceUnavailable()).mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port, { code: 4401 });
      await flush();
      expect(stopShown()).toBeNull();
      expect(embedBrowser).toHaveBeenCalledTimes(2);

      await act(async () => { vi.advanceTimersByTime(RELINK_RETRY_MS); });
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(stopShown()).toBeNull();
      expect(embedBrowser).toHaveBeenCalledTimes(3);
    });

    it('spreads each retry over the last quarter of its step, so panes that one router restart closed fetch apart', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      random.mockReturnValue(0.5);
      embedBrowser.mockRejectedValueOnce(serviceUnavailable()).mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port, { code: 4401 });
      await flush();
      await act(async () => { vi.advanceTimersByTime(RELINK_RETRY_MS * 0.875 - 1); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(embedBrowser).toHaveBeenCalledTimes(3);
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
    });

    it("brings the view back within 15 s of the router's return, even after an outage that outlasts the back-off's doubling", async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      let routerUp = false;
      embedBrowser.mockImplementation(async () => {
        if (!routerUp) throw embedRefused(424);
        return link(2);
      });
      fromViewer(DROP_CLOSED, port);
      await flush();
      // Down past the fourth retry, each at its whole delay.
      await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
      expect(port.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'browser-viewer-ticket' }));
      routerUp = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(stopShown()).toBeNull();
    });

    /* Each link fetch of one reconnect whose router never answers, in
       seconds from the close, with each retry's spread drawn as `draw`:
       0 keeps every delay whole, and a draw near 1 cuts each the most. A
       viewer with a port reconnects in place, and its frame reloads at
       RELINK_WAIT_MS; a frame whose page gave no port is replaced at once,
       so no frame is left to reload. */
    async function fetchTimesThroughOutage(draw, { hasPort = true } = {}) {
      let port = null;
      if (hasPort) {
        ({ port } = await liveViewer());
      } else {
        render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
        await flush();
        messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      }
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      random.mockReturnValue(draw);
      const closedAt = Date.now();
      const times = [];
      embedBrowser.mockImplementation(async () => {
        times.push((Date.now() - closedAt) / 1000);
        throw embedRefused(424);
      });
      if (port) fromViewer(DROP_CLOSED, port);
      else messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 1000 });
      await flush();
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_WAIT_MS - 1); });
      // The pane keeps trying for the whole wait.
      expect(screen.queryByText("The browser isn't reachable")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_RETRY_MAX_MS + 1); });
      // The wait ran out, its last fetch failed too, and the pane says why.
      expect(screen.getByText("The browser isn't reachable")).toBeInTheDocument();
      return times;
    }

    const DRAWS = [['longest', 0], ['middle', 0.5], ['shortest', 1 - 1e-9]];
    const VIEWERS = [['a viewer with a port', true], ['a frame whose page gave no port', false]];
    const VIEWER_DRAWS = VIEWERS.flatMap(([viewer, hasPort]) => DRAWS.map(([how, draw]) => [viewer, how, draw, hasPort]));

    it.each(VIEWER_DRAWS)("fetches at most 12 links in one reconnect's wait, the close's and the one at RELINK_WAIT_MS included, for %s when each retry draws its %s delay", async (_, __, draw, hasPort) => {
      const times = await fetchTimesThroughOutage(draw, { hasPort });
      expect(times.length).toBeLessThanOrEqual(12);
    });

    it.each(VIEWER_DRAWS)("fetches again within 12 s of any moment from 15 to 60 s into a reconnect, so a router back in the first minute shows the view within 15 s, for %s when each retry draws its %s delay", async (_, __, draw, hasPort) => {
      const times = await fetchTimesThroughOutage(draw, { hasPort });
      // The longest a router that returns in that span waits for the pane's next fetch.
      const waits = times.slice(1)
        .map((at, i) => [Math.max(times[i], 15), at])
        .filter(([from, at]) => at >= 15 && from <= 60)
        .map(([from, at]) => at - from);
      expect(waits.length).toBeGreaterThan(0);
      expect(Math.max(...waits)).toBeLessThanOrEqual(12);
    });

    it('retries 2, 4, 8 and then 12 s apart for the first minute of a reconnect, then 30 s apart, until the frame reloads at RELINK_WAIT_MS', async () => {
      expect(await fetchTimesThroughOutage(0)).toEqual([0, 2, 6, 14, 26, 38, 50, 62, 92, 120]);
    });

    it.each(VIEWERS)('retries at most 10 times in one wait, then fetches once more at RELINK_WAIT_MS and no sooner, for %s', async (_, hasPort) => {
      const times = await fetchTimesThroughOutage(1 - 1e-9, { hasPort });
      // Each delay cut by a quarter: 1.5, 3, 6, then 9 s apart in the first minute and 22.5 s after it.
      expect(times.map((at) => Math.round(at * 10) / 10)).toEqual([0, 1.5, 4.5, 10.5, 19.5, 28.5, 37.5, 46.5, 55.5, 64.5, 87, 120]);
    });

    /* The wait is dated by Date.now() and the watchdog by its timer, and a
       browser's two clocks can disagree by a few milliseconds: no retry of
       its own may race the watchdog's reload. */
    it("leaves the fetch at RELINK_WAIT_MS to the frame's reload once a viewer reconnecting in place has used its 10 retries, even when the wall clock runs ahead of the timers", async () => {
      const { port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      random.mockReturnValue(1 - 1e-9);
      embedBrowser.mockRejectedValue(embedRefused(424));
      fromViewer(DROP_CLOSED, port);
      await flush();
      // Up to just before the tenth retry, 87 s after the close.
      await act(async () => { await vi.advanceTimersByTimeAsync(86_000); });
      vi.setSystemTime(Date.now() + 5);
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_WAIT_MS - 86_000 - 1); });
      // The open's fetch, the close's and 10 retries.
      expect(embedBrowser).toHaveBeenCalledTimes(12);
      expect(screen.queryByText("The browser isn't reachable")).toBeNull();

      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(embedBrowser).toHaveBeenCalledTimes(13);
      expect(screen.getByText("The browser isn't reachable")).toBeInTheDocument();
    });

    it('retries a failed link after a close for a frame whose page gave no port', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      act(() => { vi.advanceTimersByTime(15_000); });
      embedBrowser.mockRejectedValueOnce(serviceUnavailable()).mockResolvedValue(link(3));
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 1000 });
      await flush();
      expect(stopShown()).toBeNull();

      await act(async () => { vi.advanceTimersByTime(RELINK_RETRY_MS); });
      expect(embedBrowser).toHaveBeenCalledTimes(3);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}3`);
      expect(stopShown()).toBeNull();
    });

    it('gives the frame a fresh link and the keyboard back when a ticket handed in place never goes live', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });

      // The new stream never says hello: the viewer has no socket left.
      embedBrowser.mockResolvedValue(link(3));
      fromViewer(DROP_CLOSED, port);
      await flush();
      const fresh = screen.getByTitle('Browser mode');
      expect(fresh).not.toBe(frame);
      expect(fresh).toHaveAttribute('src', `${VIEW}3`);
      expect(port.close).toHaveBeenCalledTimes(1);

      const freshPort = fakePort();
      fromViewer(DROP_READY, freshPort);
      expect(document.activeElement).toBe(fresh);
      expect(freshPort.postMessage).toHaveBeenCalledWith({ type: 'browser-viewer-focus' });
    });

    it('leaves the keyboard on the page body when the frame the pane reloads did not have it', async () => {
      const { frame, port } = await liveViewer();
      // The person clicks elsewhere in the app, which leaves the keyboard on the page's body.
      frame.blur();
      expect(document.activeElement).toBe(document.body);
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      embedBrowser.mockResolvedValue(link(3));
      fromViewer(DROP_CLOSED, port);
      await flush();
      const fresh = screen.getByTitle('Browser mode');
      expect(fresh).not.toBe(frame);

      const freshPort = fakePort();
      fromViewer(DROP_READY, freshPort);
      expect(document.activeElement).toBe(document.body);
      expect(freshPort.postMessage).not.toHaveBeenCalled();
    });

    it.each(['before', 'after'])("leaves the keyboard on the pane's note that the person opened %s the pane reloads the frame", async (when) => {
      const { frame, port } = await liveViewer();
      // A click on the note's summary focuses it and opens the note; the app drops focus only from a clicked button.
      const openNote = () => {
        const summary = document.querySelector('.browser-panel__note > summary');
        summary.focus();
        fireEvent.click(summary);
        return summary;
      };
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      const early = when === 'before' ? openNote() : null;
      // The ticket handed in place never goes live, so the pane reloads the frame.
      embedBrowser.mockResolvedValue(link(3));
      fromViewer(DROP_CLOSED, port);
      await flush();
      const fresh = screen.getByTitle('Browser mode');
      expect(fresh).not.toBe(frame);
      const summary = early ?? openNote();
      expect(document.activeElement).toBe(summary);

      const freshPort = fakePort();
      fromViewer(DROP_READY, freshPort);
      fromViewer(DROP_LIVE, freshPort);
      expect(document.activeElement).toBe(summary);
      expect(summary.parentElement.open).toBe(true);
      expect(freshPort.postMessage).not.toHaveBeenCalledWith({ type: 'browser-viewer-focus' });
    });

    it('gives the frame a fresh link when a ticket handed in place neither goes live nor closes in time', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });

      embedBrowser.mockResolvedValue(link(3));
      await act(async () => { vi.advanceTimersByTime(RELINK_WAIT_MS - 1); });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(screen.getByTitle('Browser mode')).not.toBe(frame);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}3`);
      expect(embedBrowser).toHaveBeenCalledTimes(3);
    });

    it('gives a frame it reloaded after a close the whole wait for its own live', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();

      // The ticket handed in place fails late, and the frame reloads.
      act(() => { vi.advanceTimersByTime(100_000); });
      embedBrowser.mockResolvedValue(link(3));
      fromViewer(DROP_CLOSED, port);
      await flush();
      const fresh = screen.getByTitle('Browser mode');
      expect(fresh).not.toBe(frame);
      fromViewer(DROP_READY, fakePort());

      await act(async () => { vi.advanceTimersByTime(RELINK_WAIT_MS - 1); });
      expect(screen.getByTitle('Browser mode')).toBe(fresh);
      expect(embedBrowser).toHaveBeenCalledTimes(3);
    });

    it("gives the reload's link the whole wait from the latest close when a ticket handed in place fails late", async () => {
      const { port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });

      // The ticket fails late, and the reload's link fails for a while.
      act(() => { vi.advanceTimersByTime(110_000); });
      const blip = new TypeError('Failed to fetch');
      embedBrowser.mockRejectedValueOnce(blip).mockRejectedValueOnce(blip).mockRejectedValueOnce(blip).mockRejectedValueOnce(blip)
        .mockResolvedValue(link(3));
      fromViewer(DROP_CLOSED, port);
      await flush();
      // Retries 2, 4 and 8 s apart all fail, past RELINK_WAIT_MS after the first close.
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(embedBrowser).toHaveBeenCalledTimes(6);
      expect(screen.queryByText("The browser isn't reachable")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}3`);
      expect(screen.queryByText("The browser isn't reachable")).toBeNull();
    });

    it('reloads the frame, then says why, when the link still fails RELINK_WAIT_MS after the close', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      fromViewer(DROP_CLOSED, port);
      await flush();
      // Each retry's failure schedules the next, so the clock runs one timer at a time.
      await act(async () => { await vi.advanceTimersByTimeAsync(RECONNECT_QUIET_MS); });
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_WAIT_MS - RECONNECT_QUIET_MS - 1); });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      // The kept frame shows the slow notice by then, and no refusal.
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      expect(screen.queryByText("The browser isn't reachable")).toBeNull();
      // The open's fetch, the close's, then 2, 4, 8, 12, 12, 12, 12 and 30 s apart.
      expect(embedBrowser).toHaveBeenCalledTimes(10);

      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.queryByTitle('Browser mode')).toBeNull();
      expect(screen.getByText("The browser isn't reachable")).toBeInTheDocument();
      expect(screen.getByText('Failed to fetch')).toBeInTheDocument();
    });

    it("keeps the frame the person reloaded during a reconnect, past the close's wait", async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      fromViewer(DROP_CLOSED, port);
      await flush();
      await act(async () => { await vi.advanceTimersByTimeAsync(110_000); });
      expect(screen.getByTitle('Browser mode')).toBe(frame);

      // The person reloads, and the new viewer is ready with its port, its hello still on the way.
      embedBrowser.mockResolvedValue(link(3));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload browser view' })); });
      const reloaded = screen.getByTitle('Browser mode');
      expect(reloaded).toHaveAttribute('src', `${VIEW}3`);
      fromViewer(DROP_READY, fakePort());
      const fetches = embedBrowser.mock.calls.length;

      // Past the close's wait, which ends 10 s after the Reload.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000 + 20_000); });
      expect(screen.getByTitle('Browser mode')).toBe(reloaded);
      expect(embedBrowser).toHaveBeenCalledTimes(fetches);
    });

    it('reloads the frame RELINK_WAIT_MS after the Reload when its viewer never goes live', async () => {
      const { port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      fromViewer(DROP_CLOSED, port);
      await flush();
      await act(async () => { await vi.advanceTimersByTimeAsync(110_000); });

      embedBrowser.mockResolvedValue(link(3));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload browser view' })); });
      const reloaded = screen.getByTitle('Browser mode');
      fromViewer(DROP_READY, fakePort());

      // Its hello never comes.
      embedBrowser.mockResolvedValue(link(4));
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_WAIT_MS - 1); });
      expect(screen.getByTitle('Browser mode')).toBe(reloaded);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.getByTitle('Browser mode')).not.toBe(reloaded);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}4`);
    });

    it("rides the back-off when the person's Reload during a reconnect gets no link, and the link that comes brings the frame", async () => {
      const { port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValue(serviceUnavailable());
      fromViewer(DROP_CLOSED, port);
      await flush();
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload browser view' })); });
      expect(stopShown()).toBeNull();

      // The router answers again.
      embedBrowser.mockResolvedValue(link(3));
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}3`);
      expect(stopShown()).toBeNull();
    });

    it("keeps trying for RELINK_WAIT_MS from the person's Reload during a reconnect, then says why", async () => {
      const { port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      fromViewer(DROP_CLOSED, port);
      await flush();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload browser view' })); });
      const fetches = embedBrowser.mock.calls.length;

      // Past the close's wait, still trying: 2, 4, 8, 12, 12, 12, 12 and 30 s apart from the Reload.
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_WAIT_MS - 1); });
      expect(screen.queryByText("The browser isn't reachable")).toBeNull();
      expect(embedBrowser).toHaveBeenCalledTimes(fetches + 8);

      // The Reload took the frame down for its new link, so the watchdog has none to reload: the next retry, the first past that wait, says why.
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_RETRY_MAX_MS); });
      expect(screen.getByText("The browser isn't reachable")).toBeInTheDocument();
      expect(screen.getByText('Failed to fetch')).toBeInTheDocument();
      expect(embedBrowser).toHaveBeenCalledTimes(fetches + 9);
    });

    it('holds a hand-back that a slow pane takes during an outage until the link comes', async () => {
      resetHandBack();
      const { rerender } = render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      const port = fakePort();
      fromViewer(DROP_READY, port);
      fromViewer(DROP_LIVE, port);
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      // The ticket handed in place never goes live, and the router stops answering.
      embedBrowser.mockRejectedValue(serviceUnavailable());
      fromViewer(DROP_CLOSED, port);
      await flush();
      await act(async () => { await vi.advanceTimersByTimeAsync(STARTING_TIMEOUT_MS); });
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();

      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      let end = null;
      void handedBack('t-abc').then((value) => { end = value; });
      rerender(<BrowserPanel sessionId="t-abc" onClose={() => {}} retrySignal={1} />);
      await flush();
      expect(end).toBeNull();
      expect(screen.queryByText("The browser isn't reachable")).toBeNull();

      embedBrowser.mockResolvedValue(link(4));
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}4`);
      fromViewer(DROP_READY, fakePort());
      messageFrom(frameWindow(), { type: 'browser-viewer-control', holder: 'human', reason: 'sign in', watching: false });
      await flush();
      expect(end).toBe('sent');
      resetHandBack();
    });

    it.each(['Try again', 'a hand-back'])("keeps the frame that %s brings to a slow pane during a reconnect, past the close's wait", async (asker) => {
      const { rerender } = render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      const port = fakePort();
      fromViewer(DROP_READY, port);
      fromViewer(DROP_LIVE, port);
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      // The ticket handed in place never goes live, and the frame that close reloads never says it is ready.
      embedBrowser.mockResolvedValue(link(3));
      fromViewer(DROP_CLOSED, port);
      await flush();
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();

      embedBrowser.mockResolvedValue(link(4));
      if (asker === 'Try again') {
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
      } else {
        rerender(<BrowserPanel sessionId="t-abc" onClose={() => {}} retrySignal={1} />);
        await flush();
      }
      const fresh = screen.getByTitle('Browser mode');
      expect(fresh).toHaveAttribute('src', `${VIEW}4`);
      fromViewer(DROP_READY, fakePort());
      const fetches = embedBrowser.mock.calls.length;

      // Past the close's wait, which ends RELINK_WAIT_MS - STARTING_TIMEOUT_MS after the request.
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_WAIT_MS - STARTING_TIMEOUT_MS + 20_000); });
      expect(screen.getByTitle('Browser mode')).toBe(fresh);
      expect(embedBrowser).toHaveBeenCalledTimes(fetches);
    });

    it('reloads the frame when the network comes back after the wait and the ticket still fails', async () => {
      const { port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      fromViewer(DROP_CLOSED, port);
      await flush();
      // The wait runs out with no link, and then the reload's fetch succeeds.
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_WAIT_MS - 1); });
      embedBrowser.mockResolvedValueOnce(link(3));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      const reloaded = screen.getByTitle('Browser mode');
      expect(reloaded).toHaveAttribute('src', `${VIEW}3`);
      fromViewer(DROP_READY, fakePort());

      // Its viewer isn't live yet: a ticket fetched now that fails reloads the frame again.
      embedBrowser.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(link(4));
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}4`);
      expect(screen.getByTitle('Browser mode')).not.toBe(reloaded);
    });

    it.each([401, 403])('says why at once when the link after a close is refused (%s), for a viewer with a port', async (status) => {
      const { port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValue(embedRefused(status));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.queryByTitle('Browser mode')).toBeNull();
      expect(screen.getByText("The browser isn't reachable")).toBeInTheDocument();
      expect(screen.getByText(`API /browse/embed returned ${status}`)).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_WAIT_MS); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
    });

    it.each([401, 403])('says why at once when the link after a close is refused (%s), for a frame whose page gave no port', async (status) => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      act(() => { vi.advanceTimersByTime(15_000); });
      embedBrowser.mockRejectedValue(embedRefused(status));
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 1000 });
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('Starting your browser…')).toBeNull();
      expect(screen.getByText(`API /browse/embed returned ${status}`)).toBeInTheDocument();
    });

    it('says why at once when the link is refused as the tab shows again', async () => {
      await liveViewer();
      setVisibility('hidden');
      await act(async () => { vi.advanceTimersByTime(60 * 60_000); });
      embedBrowser.mockRejectedValue(embedRefused(401));
      setVisibility('visible');
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByText('API /browse/embed returned 401')).toBeInTheDocument();
    });

    it.each([408, 424, 429, 502])('tries a link that failed with %s again on the back-off', async (status) => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockRejectedValueOnce(embedRefused(status)).mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(stopShown()).toBeNull();
      await act(async () => { vi.advanceTimersByTime(RELINK_RETRY_MS); });
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
    });

    it("takes no port, keyboard or link from another window's ready, live and close", async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      frameWindow();
      const stranger = { postMessage: vi.fn() };
      const port = fakePort();
      messageFrom(stranger, { type: 'browser-viewer-ready' }, [port]);
      messageFrom(stranger, { type: 'browser-viewer-live' });
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      messageFrom(stranger, { type: 'browser-viewer-closed', code: 1006 });
      await act(async () => { vi.advanceTimersByTime(RELINK_WAIT_MS); });
      expect(document.activeElement).toBe(document.body);
      expect(port.postMessage).not.toHaveBeenCalled();
      expect(embedBrowser).toHaveBeenCalledTimes(1);
    });

    it('stops after a second failed open for a viewer with a port that never goes live', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      fromViewer(DROP_READY, fakePort());
      act(() => { vi.advanceTimersByTime(15_000); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, null);
      await flush();
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}2`);

      fromViewer(DROP_READY, fakePort());
      act(() => { vi.advanceTimersByTime(15_000); });
      fromViewer(DROP_CLOSED, null);
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(screen.getByText('The browser view keeps closing. Try again in a moment.')).toBeInTheDocument();
    });

    it("waits for the viewer's own close after the frame the watchdog reloaded, and counts that close as a failed open", async () => {
      const { port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      embedBrowser.mockResolvedValue(link(3));
      await act(async () => { vi.advanceTimersByTime(RELINK_WAIT_MS); });
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}3`);

      // Its viewer says ready and neither goes live nor closes: no second watchdog fetches.
      fromViewer(DROP_READY, fakePort());
      await act(async () => { vi.advanceTimersByTime(10 * RELINK_WAIT_MS); });
      expect(embedBrowser).toHaveBeenCalledTimes(3);

      // The router ends a stream that never starts, and the viewer says so: a failed open.
      embedBrowser.mockResolvedValue(link(4));
      fromViewer(DROP_CLOSED, null);
      await flush();
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}4`);
      fromViewer(DROP_READY, fakePort());
      act(() => { vi.advanceTimersByTime(15_000); });
      fromViewer(DROP_CLOSED, null);
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(4);
      expect(screen.getByText('The browser view keeps closing. Try again in a moment.')).toBeInTheDocument();
    });

    it('fetches nothing on online for a viewer with a port that is ready and not yet live', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      fromViewer(DROP_READY, fakePort());
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(embedBrowser).toHaveBeenCalledTimes(1);
    });

    it('ends the reconnect once the frame a close reloaded is ready with no port, so a later failed link shows at once', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });
      act(() => { vi.advanceTimersByTime(15_000); });
      embedBrowser.mockResolvedValue(link(2));
      messageFrom(frameWindow(), { type: 'browser-viewer-closed', code: 1000 });
      await flush();
      messageFrom(frameWindow(), { type: 'browser-viewer-ready' });

      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(screen.getByText('Failed to fetch')).toBeInTheDocument();
    });

    /* A network change can leave the live stream half-open, with no close to
       say so: the new ticket's socket replaces it once it says hello, and
       the frame stays. */
    it('hands a live viewer a fresh ticket in place when the network comes back, and changes nothing when that fetch fails', async () => {
      const { frame, port } = await liveViewer();
      embedBrowser.mockResolvedValue(link(2));
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      fromViewer(DROP_LIVE, port);
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(frame).toHaveAttribute('src', `${VIEW}1`);

      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      await act(async () => { window.dispatchEvent(new Event('online')); });
      await act(async () => { await vi.advanceTimersByTimeAsync(RELINK_WAIT_MS); });
      expect(embedBrowser).toHaveBeenCalledTimes(3);
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(stopShown()).toBeNull();
      expect(ticketsOnWindow()).toEqual([]);
    });
  });

  describe('the lease and a hidden tab', () => {
    // link() leaves 780 s between the ticket's redeem-by time and the lease's end.
    const RENEW_AFTER_MS = 780_000;

    it('hands the open viewer a fresh ticket one ticket-life before its lease ends, and only while the tab is visible', async () => {
      const { frame, port } = await liveViewer();
      embedBrowser.mockResolvedValue(link(2));
      await act(async () => { vi.advanceTimersByTime(RENEW_AFTER_MS - 1); });
      expect(embedBrowser).toHaveBeenCalledTimes(1);
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      fromViewer(DROP_LIVE, port);

      setVisibility('hidden');
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-pause' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      await act(async () => { vi.advanceTimersByTime(2 * 60 * 60_000); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);

      embedBrowser.mockResolvedValue(link(3));
      setVisibility('visible');
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(3);
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok3' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(frame).toHaveAttribute('src', `${VIEW}1`);
      expect(document.activeElement).toBe(frame);
      expect(ticketsOnWindow()).toEqual([]);

      // That ticket never goes live: the frame reloads with a fresh link once the wait runs out.
      embedBrowser.mockResolvedValue(link(4));
      await act(async () => { vi.advanceTimersByTime(RELINK_WAIT_MS - 1); });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(screen.getByTitle('Browser mode')).not.toBe(frame);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}4`);
    });

    it('gives no renewal to a viewer with a port that never went live', async () => {
      render(<BrowserPanel sessionId="t-abc" onClose={() => {}} />);
      await flush();
      fromViewer(DROP_READY, fakePort());
      await act(async () => { vi.advanceTimersByTime(RENEW_AFTER_MS); });
      expect(embedBrowser).toHaveBeenCalledTimes(1);
    });

    it('gives a frame reloaded from a live viewer no renewal until its own viewer goes live', async () => {
      await liveViewer();
      embedBrowser.mockResolvedValue(link(2));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload browser view' })); });
      const port = fakePort();
      fromViewer(DROP_READY, port);
      await act(async () => { vi.advanceTimersByTime(RENEW_AFTER_MS); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(port.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'browser-viewer-ticket' }));
    });

    it('gives a link with no lease no renewal', async () => {
      const { lease_expires_at: _lease, ...noLease } = link();
      embedBrowser.mockResolvedValue(noLease);
      await liveViewer();
      await act(async () => { vi.advanceTimersByTime(2 * 60 * 60_000); });
      expect(embedBrowser).toHaveBeenCalledTimes(1);
    });

    it('starts the count of failed opens over when the tab shows again', async () => {
      const { port } = await liveViewer();
      // A quick drop counts one failed open.
      act(() => { vi.advanceTimersByTime(5_000); });
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port);
      await flush();
      setVisibility('hidden');
      embedBrowser.mockResolvedValue(link(3));
      setVisibility('visible');
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok3' });

      // That ticket fails: one failed open since the tab showed, so the frame reloads.
      act(() => { vi.advanceTimersByTime(15_000); });
      embedBrowser.mockResolvedValue(link(4));
      fromViewer(DROP_CLOSED, port);
      await flush();
      expect(stopShown()).toBeNull();
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}4`);
    });

    it('a connection that drops within 10 s of a renewal relinks and counts nothing', async () => {
      const { frame, port } = await liveViewer();
      // Twice: a close rule that timed from the renewal would stop on the second.
      for (const n of [2, 4]) {
        embedBrowser.mockResolvedValue(link(n));
        await act(async () => { vi.advanceTimersByTime(RENEW_AFTER_MS); });
        expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: `tok${n}` });
        fromViewer(DROP_LIVE, port);

        act(() => { vi.advanceTimersByTime(5_000); });
        embedBrowser.mockResolvedValue(link(n + 1));
        fromViewer(DROP_CLOSED, port);
        await flush();
        expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: `tok${n + 1}` });
        fromViewer(DROP_LIVE_AGAIN, port);
        expect(stopShown()).toBeNull();
        expect(screen.getByTitle('Browser mode')).toBe(frame);
      }
      expect(embedBrowser).toHaveBeenCalledTimes(5);
    });

    it('does nothing when a renewal fails, and the lease close then relinks', async () => {
      const { frame, port } = await liveViewer();
      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      await act(async () => { vi.advanceTimersByTime(RENEW_AFTER_MS); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(port.postMessage).toHaveBeenCalledTimes(1);
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(stopShown()).toBeNull();

      // The live socket runs on to its lease, and the router closes it.
      await act(async () => { vi.advanceTimersByTime(120_000); });
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      embedBrowser.mockResolvedValue(link(2));
      fromViewer(DROP_CLOSED, port, { code: 4401 });
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
    });

    it('leaves a viewer it paused alone while the tab is hidden, even when a close crosses the pause', async () => {
      const { frame, port } = await liveViewer();
      act(() => { vi.advanceTimersByTime(QUICK_CLOSE_MS); });
      setVisibility('hidden');
      // The viewer posted this before the pause reached it.
      fromViewer(DROP_CLOSED, port);
      await act(async () => { vi.advanceTimersByTime(RELINK_WAIT_MS); });
      expect(embedBrowser).toHaveBeenCalledTimes(1);
      expect(screen.getByTitle('Browser mode')).toBe(frame);

      embedBrowser.mockResolvedValue(link(2));
      setVisibility('visible');
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
    });

    /* The paused viewer's picture is from before the tab hid, and its own
       line still says Paused while its new socket waits on a browser that
       starts again. */
    it('says the browser is starting while the viewer it paused reconnects as the tab shows, and offers to try again when that takes too long', async () => {
      const { frame } = await liveViewer();
      setVisibility('hidden');
      await act(async () => { vi.advanceTimersByTime(20 * 60_000); });
      embedBrowser.mockResolvedValue(link(2));
      setVisibility('visible');
      await flush();
      expect(screen.queryByRole('status')).toBeNull();
      act(() => { vi.advanceTimersByTime(RECONNECT_QUIET_MS); });
      expect(screen.getByRole('status')).toHaveTextContent('Starting your browser…');
      act(() => { vi.advanceTimersByTime(STARTING_TIMEOUT_MS); });
      expect(screen.getByText('Your browser is taking longer than usual')).toBeInTheDocument();
      expect(screen.getByTitle('Browser mode')).toBe(frame);
      expect(document.activeElement).toBe(frame);
    });

    it('renews nothing for a live that crosses the pause, and reloads the frame when the ticket it hands as the tab shows never goes live', async () => {
      const { frame, port } = await liveViewer();
      setVisibility('hidden');
      // The viewer posted this before the pause reached it.
      fromViewer(DROP_LIVE, port);
      await act(async () => { vi.advanceTimersByTime(2 * 60 * 60_000); });
      expect(embedBrowser).toHaveBeenCalledTimes(1);

      embedBrowser.mockResolvedValue(link(2));
      setVisibility('visible');
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      embedBrowser.mockResolvedValue(link(3));
      await act(async () => { vi.advanceTimersByTime(RELINK_WAIT_MS); });
      expect(screen.getByTitle('Browser mode')).not.toBe(frame);
      expect(screen.getByTitle('Browser mode')).toHaveAttribute('src', `${VIEW}3`);
    });

    /* The pause closes the viewer's sockets and posts nothing: the card's
       Done, continue waits until the ticket the pane hands as the tab shows
       says again who holds the browser. */
    it('holds a hand-back for a viewer it paused until its next socket says who holds the browser', async () => {
      resetHandBack();
      const { port } = await liveViewer();
      const win = frameWindow();
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      setVisibility('hidden');
      embedBrowser.mockResolvedValue(link(2));
      setVisibility('visible');
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      expect(win.postMessage).not.toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      fromViewer(DROP_LIVE_AGAIN, port);
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      await flush();
      expect(win.postMessage).toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      resetHandBack();
    });

    /* A control the viewer posted before the pause reached it comes from a
       socket the pause closed: the paused viewer runs no Done, so the
       hand-back waits for the hello on the ticket the pane hands as the tab
       shows. */
    it('registers no paused viewer for a control that crosses the pause, and registers it again at its next hello', async () => {
      resetHandBack();
      const { port } = await liveViewer();
      const win = frameWindow();
      setVisibility('hidden');
      // The viewer posted this before the pause reached it.
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      embedBrowser.mockResolvedValue(link(2));
      setVisibility('visible');
      await flush();
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok2' });
      expect(await handBackBrowser('t-abc', { desktop: false })).toBe('waiting');
      expect(win.postMessage).not.toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      fromViewer(DROP_LIVE_AGAIN, port);
      messageFrom(win, { type: 'browser-viewer-control', holder: 'human', reason: 'sign in' });
      await flush();
      expect(win.postMessage).toHaveBeenCalledWith({ type: 'browser-hand-back' }, '*');
      resetHandBack();
    });

    it('relinks when the network comes back after the fetch as the tab shows failed, even after a live that crossed the pause', async () => {
      const { frame, port } = await liveViewer();
      setVisibility('hidden');
      fromViewer(DROP_LIVE, port);
      embedBrowser.mockRejectedValue(new TypeError('Failed to fetch'));
      setVisibility('visible');
      await flush();
      expect(embedBrowser).toHaveBeenCalledTimes(2);

      embedBrowser.mockResolvedValue(link(3));
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(embedBrowser).toHaveBeenCalledTimes(3);
      expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'browser-viewer-ticket', ticket: 'tok3' });
      expect(screen.getByTitle('Browser mode')).toBe(frame);
    });
  });
});
