// The first apps' sites in the live step-by-step eval's harness browser (the server's stepwise_apps/fixtures.md):
// each site's usual URL is answered with a local fixture page, inside the harness browser only. Every page target is
// attached over the debugging port and its http(s) requests are paused: a mapped one is answered from the fixture
// folder, any other fails. The browser's resolver also sends every host to a closed local port (BROWSER_FLAGS), so a
// request that escaped the pause still reaches nothing.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Flags for the harness browser: no host resolves to anything but a closed port on this machine. */
export const BROWSER_FLAGS = ['--host-resolver-rules=MAP * 127.0.0.1:1'];

/** The first apps' tabs: the URL each opens at and its title there. A page not built yet is a stub with the title. */
export const APP_PAGES = {
  gmail: { url: 'https://mail.google.com/mail/u/0/#inbox', title: 'Inbox (3) – dana@example.com – Gmail' },
  gdocs: { url: 'https://docs.google.com/document/d/fixture-q3-plan/edit', title: 'Q3 plan – Google Docs' },
  gslides: { url: 'https://docs.google.com/presentation/d/fixture-launch-review/edit', title: 'Launch review – Google Slides' },
  gsheets: { url: 'https://docs.google.com/spreadsheets/d/fixture-budget-2026/edit', title: 'Budget 2026 – Google Sheets' },
  gcalendar: { url: 'https://calendar.google.com/calendar/r/week/2026/12/22', title: 'Calendar – Week of December 21, 2026' },
  google: { url: 'https://www.google.com/', title: 'Google' },
};

/** A host served locally: the fixture page for a path there, or null (the request fails). The search page renders
 *  its results itself at /?q=… (the browser treats a navigation to its default engine's /search apart). */
const HOST_PAGES = [
  [/^mail\.google\.com$/, () => 'gmail.html'],
  [/^docs\.google\.com$/, (path) => (path.startsWith('/document/') ? 'docs.html' : path.startsWith('/presentation/') ? 'slides.html' : path.startsWith('/spreadsheets/') ? 'sheets.html' : null)],
  [/^(?:www\.)?google\.com$/, (path) => (path === '/' ? 'google.html' : null)],
  [/^calendar\.google\.com$/, (path) => (path.startsWith('/calendar/') ? 'calendar.html' : null)],
];

/** Other hosts a case goes to by name ("go to example dot org"): a stub with the page's usual title. */
const HOST_STUBS = [[/^(?:www\.)?example\.(?:org|com|net)$/, 'Example Domain'], [/^weather\.example\.net$/, 'Weather Example'], [/^recipes\.example\.org$/, 'Recipes Example']];

/** How long after a page-opened tab attaches its URL is read back to send it there again. */
const REOPEN_MS = 50;
const REOPEN_TRIES = 40;

const STUB = (title) => `<!doctype html><meta charset="utf-8"><title>${title.replace(/[<&]/g, '')}</title><p>A fixture page not built yet.</p>`;

/** What a request to `url` gets: the page's HTML, or null when it must fail. */
export function answerFor(url, web) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const hit = HOST_PAGES.find(([re]) => re.test(u.hostname));
  const file = hit ? hit[1](u.pathname) : null;
  if (file && existsSync(join(web, file))) return readFileSync(join(web, file));
  const named = HOST_STUBS.find(([re]) => re.test(u.hostname));
  if (named && u.pathname === '/') return Buffer.from(STUB(named[1]));
  const stub = Object.values(APP_PAGES).find((p) => { const a = new URL(p.url); return a.hostname === u.hostname && a.pathname === u.pathname; });
  return stub && !(hit && file) ? Buffer.from(STUB(stub.title)) : null;
}

/**
 * The map over one browser connection. `send(method, params, sessionId)` is the browser endpoint's command; the
 * caller hands every event from it to `onEvent`. `start()` attaches the browser's targets; `openTab(url, params)`
 * opens a tab blank and sends it to `url` once its requests are paused, so even its first request is answered here
 * (a target made with its URL loads before the pause starts).
 */
export function createHostMap({ send, web }) {
  const pausing = new Map();
  const openedTabs = new Set();
  const pausedSession = (targetId) => {
    if (!pausing.has(targetId)) { let done; const p = new Promise((r) => { done = r; }); p.done = done; pausing.set(targetId, p); }
    return pausing.get(targetId);
  };
  const autoAttach = (sessionId) => send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
  function onEvent(m) {
    if (m.method === 'Target.attachedToTarget') {
      const child = m.params.sessionId;
      const type = m.params.targetInfo?.type;
      const go = () => send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => null);
      // A tab target holds its page: attached in turn, so the page's requests are paused too.
      if (type === 'tab') {
        // A tab a page opened: its page (attached under this tab's session) is sent to its URL again below.
        if (m.params.targetInfo?.openerId) openedTabs.add(child);
        autoAttach(child).catch(() => null).finally(go);
      }
      else if (['page', 'iframe', 'worker', 'service_worker', 'shared_worker'].includes(type)) {
        const info = m.params.targetInfo || {};
        send('Fetch.enable', { patterns: [{ urlPattern: 'http://*' }, { urlPattern: 'https://*' }] }, child)
          .then(() => { if (type === 'page') pausedSession(info.targetId).done(child); })
          .catch(() => null).finally(() => {
            go();
            // A tab a page opened (a middle click, a target=_blank link): the browser starts its first request
            // before the tab can be paused, so that request reaches the closed port. Sent there again once paused.
            // (A middle click's tab attaches with no URL yet and often no opener; a tab made here is about:blank.)
            if (type === 'page' && (info.openerId || info.url === '' || openedTabs.has(m.sessionId))) {
              // Its URL read back every REOPEN_MS until it has one (up to REOPEN_TRIES), then sent there.
              const again = (left) => setTimeout(() => {
                send('Target.getTargetInfo', { targetId: info.targetId }).then((r) => {
                  const url = r?.targetInfo?.url || '';
                  if (/^https?:/.test(url)) return send('Page.navigate', { url }, child);
                  if (left > 1) again(left - 1);
                  return null;
                }).catch(() => null);
              }, REOPEN_MS);
              again(REOPEN_TRIES);
            }
          });
      } else go();
      return;
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const body = request.method === 'GET' ? answerFor(request.url, web) : null;
    if (body) send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }, { name: 'Cache-Control', value: 'no-store' }], body: body.toString('base64') }, m.sessionId).catch(() => null);
    else send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, m.sessionId).catch(() => null);
  }
  async function openTab(url, params = {}) {
    if (!/^https?:/.test(url)) return send('Target.createTarget', { url, ...params });
    const t = await send('Target.createTarget', { url: 'about:blank', ...params });
    const session = await Promise.race([pausedSession(t.targetId), new Promise((r) => { setTimeout(() => r(null), 5000); })]);
    if (!session) throw new Error("the harness browser didn't pause a new tab's requests");
    await send('Page.navigate', { url }, session);
    return t;
  }
  return { start: () => autoAttach(undefined), onEvent, openTab };
}
