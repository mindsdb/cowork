/*
 * The embedded Claude Code terminal for a saved claude-code-harness task, in
 * place of ChatView's transcript and Composer. It runs the user's own `claude`
 * CLI in a real PTY in the Electron main process (coding-terminal.ts) and
 * streams its output here through xterm.js.
 *
 * Opening the task starts nothing. The user can relaunch on their own sign-in
 * or, with an active grant, on MindsHub. A notice says whether the launch
 * resumed the saved conversation or started a new one. Leaving the task view
 * doesn't stop the PTY, so coming back reconnects to the same session. A
 * relaunch that is still starting when the user comes back shows as starting,
 * and its notice or error shows once it settles.
 *
 * xterm.js and its fit addon are imported dynamically (desktop-only, heavy,
 * and node-pty is an optional native dependency on the main-process side), so
 * they never enter the web bundle.
 */
import { useEffect, useRef, useState } from 'react';
import { host } from '../../platform/host';
import { useTranslation } from '../../lib/i18n';
import { Button } from './ui';
import { CODE_TERMINAL_FONT_SIZE, loadTerminalFont, terminalFontFamily } from '../terminal/terminalFont';
import { TERMINAL_SCROLLBACK_LINES, terminalTheme } from '../terminal/terminalTheme';

/* A transparent background lets the app's real background, whatever is
   behind ChatView, show through instead of a flat fill. The cursor accent
   keeps a solid color, since it is the text painted under the block cursor. */
function readTerminalTheme() {
  const style = getComputedStyle(document.body);
  const get = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  return {
    ...terminalTheme({ foreground: '--ink' }),
    background: 'transparent',
    cursorAccent: get('--bg', '#1e1e1e'),
    selectionBackground: get('--line', '#3a3d40'),
  };
}

const NOTICE_KEYS = {
  resumed: 'codingTerminal.noticeResumed',
  'new-no-transcript': 'codingTerminal.noticeNewNoTranscript',
  'new-project-folder': 'codingTerminal.noticeNewProjectFolder',
};
const MINDSHUB_NOTICE_KEYS = {
  resumed: 'codingTerminal.mindsHubResumed',
  'new-no-transcript': 'codingTerminal.mindsHubNew',
  'new-project-folder': 'codingTerminal.mindsHubProject',
};
const GRANT_HINT_KEYS = {
  hidden: 'codingTerminal.relaunchOwnHint',
  wrong_org: 'codingTerminal.wrongOrg',
  wrong_key_org: 'codingTerminal.wrongKeyOrg',
  retrying: 'codingTerminal.retrying',
};
/* The line a MindsHub session shows once its access ended, by mode. It stays
   after Claude exits, until the next relaunch or a close. */
const ENDED_KEYS = {
  mindshub_revoked: 'codingTerminal.accessEnded',
  mindshub_restarted: 'codingTerminal.accessEndedRestart',
};

/* Main's refusals of a task folder, by code. The strings live in app.json
   under codingFolder, because the delete prompt shows the same ones. */
const FOLDER_REFUSAL_KEYS = {
  link: 'codingFolder.link',
  missingProject: 'codingFolder.missingProject',
  notAFolder: 'codingFolder.notAFolder',
  badTaskId: 'codingFolder.badTaskId',
  badProjectPath: 'codingFolder.badProjectPath',
};

/* Main's other reasons a relaunch didn't start, by code. recordUnreadable
   names the record's path. */
const START_FAILURE_KEYS = {
  notInstalled: 'codingTerminal.notInstalled',
  recordUnreadable: 'codingTerminal.recordUnreadable',
  timedOut: 'codingTerminal.timedOut',
  hostExited: 'codingTerminal.hostExited',
  stopped: 'codingTerminal.stopped',
  prepareFailed: 'codingTerminal.prepareFailed',
  hostError: 'codingTerminal.hostError',
  managedLogin: 'codingTerminal.managedLogin',
  mintFailed: 'codingTerminal.mintFailed',
  missingModel: 'codingTerminal.missingModel',
  closeFailed: 'codingTerminal.closeFailed',
};

/* A relaunch takes a second or two in main, and the user can leave the task
   and come back meanwhile. ChatView mounts a new view for each task it
   shows, so these live at module level: the tasks whose relaunch main is
   still starting, the view that shows each task now, and each result that
   settled while no view showed its task. A view that comes back to the task
   shows the start, then applies its result. */
const startsInFlight = new Set();
const shownViews = new Map();
const unshownResults = new Map();

/* Hands a settled relaunch to the view that shows its task, or keeps it for
   the next view that does. */
function settleStart(taskId, result) {
  startsInFlight.delete(taskId);
  const apply = shownViews.get(taskId);
  if (apply) apply(result);
  else unshownResults.set(taskId, result);
}

export function __resetRelaunchesForTests() {
  startsInFlight.clear();
  shownViews.clear();
  unshownResults.clear();
}

export default function CodingTerminal({ taskId, projectPath, projectId, model }) {
  const { t } = useTranslation('chat');
  const { t: tApp } = useTranslation('app');
  const containerRef = useRef(null);
  const termRef = useRef(null);
  /* "Close terminal" unmounts once the session closes, so focus moves to the
     own sign-in relaunch that takes its place instead of falling to the page. */
  const relaunchOwnRef = useRef(null);
  const focusRelaunchRef = useRef(false);
  /* The task whose state this view holds. React's StrictMode runs the effect
     twice for one task, and the second run must keep what the first applied. */
  const viewTaskRef = useRef(null);
  /* A refused start, or the terminal failing to load, as main's answer. */
  const [error, setError] = useState(null);
  const [exited, setExited] = useState(null);
  const [notice, setNotice] = useState(null);
  // null until the terminal has loaded and asked main whether a session runs.
  const [running, setRunning] = useState(null);
  const [starting, setStarting] = useState(false);
  const [closing, setClosing] = useState(false);
  const [mode, setMode] = useState(null);
  const [grant, setGrant] = useState('hidden');
  const hosted = mode === 'mindshub' || mode === 'mindshub_revoked' || mode === 'mindshub_restarted';
  const noticeKeys = hosted ? MINDSHUB_NOTICE_KEYS : NOTICE_KEYS;
  /* A MindsHub relaunch runs the task's saved model, so a task without one
     can't use it. Main checks the model again before it mints. */
  const savedModel = typeof model === 'string' && model.trim() !== '';
  const grantHint = grant === 'allowed' && !savedModel ? 'codingTerminal.missingModel' : GRANT_HINT_KEYS[grant];

  useEffect(() => {
    if (running !== false || !focusRelaunchRef.current) return;
    focusRelaunchRef.current = false;
    relaunchOwnRef.current?.focus();
  }, [running]);

  // Read the sidecar's cached decision. Minting checks auth again in main.
  // A running PTY has its own revocation state even if the user later regains access.
  useEffect(() => {
    if (running === null) return;
    let disposed = false;
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        if (running) {
          const currentMode = await host.getCodingTerminalMode(taskId);
          if (!disposed && currentMode) setMode(currentMode);
        } else {
          const currentGrant = await host.getMindsHubGrant();
          if (!disposed) setGrant(currentGrant.state);
        }
      } catch {
        if (!disposed && !running) setGrant(previous => previous === 'allowed' || previous === 'retrying' ? 'retrying' : 'hidden');
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [taskId, running]);

  useEffect(() => {
    let disposed = false;
    if (viewTaskRef.current !== taskId) {
      viewTaskRef.current = taskId;
      setRunning(null);
      setMode(null);
      setGrant('hidden');
      setClosing(false);
      setNotice(null);
      setError(null);
      setExited(null);
      // Only a start still in flight for this task holds this view.
      setStarting(startsInFlight.has(taskId));
    }
    const applyStart = (result) => {
      setStarting(false);
      if (!result?.ok) {
        setError(result ?? { ok: false });
        return;
      }
      setRunning(true);
      setMode(result.mode ?? 'own_login');
      setNotice(result.notice ?? null);
      /* The Relaunch button unmounts now, so focus would fall to the page,
         and Claude Code's first prompt would wait for a click on the pane. */
      termRef.current?.focus();
    };
    shownViews.set(taskId, applyStart);
    const unshown = unshownResults.get(taskId);
    if (unshown) {
      unshownResults.delete(taskId);
      applyStart(unshown);
    }
    let term = null;
    let fitAddon = null;
    let resizeObserver = null;
    let themeObserver = null;
    let unsubData = () => {};
    let unsubExit = () => {};

    (async () => {
      let Terminal, FitAddon;
      try {
        [{ Terminal }, { FitAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit'),
        ]);
        await import('@xterm/xterm/css/xterm.css');
      } catch {
        if (!disposed) setError({ ok: false, reason: '', code: 'unsupported' });
        return;
      }
      const fontFamily = terminalFontFamily();
      await loadTerminalFont(fontFamily, CODE_TERMINAL_FONT_SIZE);
      if (disposed || !containerRef.current) return;

      term = new Terminal({
        fontFamily,
        fontSize: CODE_TERMINAL_FONT_SIZE,
        cursorBlink: true,
        theme: readTerminalTheme(),
        allowProposedApi: true,
        scrollback: TERMINAL_SCROLLBACK_LINES,
      });
      fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(containerRef.current);
      fitAddon.fit();
      termRef.current = term;

      // Follow live theme/8-bit-skin toggles — xterm's theme option can be
      // reassigned post-construction and it repaints immediately.
      themeObserver = new MutationObserver(() => {
        term.options.theme = readTerminalTheme();
      });
      themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'data-skin'] });

      unsubData = host.onCodingTerminalData((id, data) => {
        if (id === taskId) term.write(data);
      });
      unsubExit = host.onCodingTerminalExit((id, exitCode) => {
        if (id !== taskId) return;
        setExited(exitCode);
        setRunning(false);
      });
      term.onData((data) => host.sendCodingTerminalInput(taskId, data));

      const alreadyRunning = await host.isCodingTerminalRunning(taskId);
      if (disposed) return;
      setRunning(alreadyRunning);
      if (alreadyRunning) {
        // Reconnecting to an already-running session: this xterm instance
        // is brand new and has no scrollback of whatever happened while
        // the task view was unmounted, so it starts fully blank. Claude
        // Code (like most TUIs) only repaints on an actual SIGWINCH size
        // change — resizing to the SAME cols/rows the terminal already
        // has is a no-op that never reaches the child, so the screen
        // would otherwise stay blank until something else (e.g. the user
        // manually resizing the window) happens to change the size for
        // real. Nudging down a column and immediately back forces two
        // real size changes, guaranteeing a redraw either way.
        host.resizeCodingTerminal(taskId, Math.max(1, term.cols - 1), term.rows);
        setTimeout(() => {
          if (!disposed) host.resizeCodingTerminal(taskId, term.cols, term.rows);
        }, 50);
      }

      resizeObserver = new ResizeObserver(() => {
        if (!fitAddon || !term) return;
        fitAddon.fit();
        host.resizeCodingTerminal(taskId, term.cols, term.rows);
      });
      resizeObserver.observe(containerRef.current);
    })();

    return () => {
      disposed = true;
      if (shownViews.get(taskId) === applyStart) shownViews.delete(taskId);
      unsubData();
      unsubExit();
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      term?.dispose();
      termRef.current = null;
    };
  }, [taskId]);

  /* The sentence for a refused start, then `detail`, raw text such as an OS
     error that no app string can translate. A known code gets the app's own
     translated words, so main's English reason shows only when no code says
     what went wrong. */
  const sentenceFor = (result) => {
    const code = result?.code;
    if (code && Object.hasOwn(FOLDER_REFUSAL_KEYS, code)) return tApp(FOLDER_REFUSAL_KEYS[code], { path: result.path ?? '' });
    if (code && Object.hasOwn(START_FAILURE_KEYS, code)) return t(START_FAILURE_KEYS[code], { path: result.path ?? '' });
    if (code === 'updateDesktop') return t('codingTerminal.updateDesktop');
    if (code === 'oldClaudeCode') return t('codingTerminal.oldClaudeCode', { version: result.version ?? '', minimum: result.minimum ?? '' });
    if (code === 'unsupported') return t('codingTerminal.unavailable');
    return null;
  };
  const refusalText = (result) => {
    const sentence = sentenceFor(result);
    if (sentence === null) return result?.reason || t('codingTerminal.couldNotStart');
    return result.detail ? `${sentence} ${result.detail}` : sentence;
  };

  /* The user can switch to another task or leave the view while main starts
     `claude`. settleStart then hands the result to whichever view shows the
     started task, never to a view of another task. */
  const relaunch = async (onMindsHub) => {
    const term = termRef.current;
    if (!term || starting) return;
    const startedFor = taskId;
    setStarting(true);
    setError(null);
    setNotice(null);
    setMode(null);
    setExited(null);
    term.reset();
    startsInFlight.add(startedFor);
    let result;
    try {
      const opts = { projectPath, projectId: projectId ?? null, ...(onMindsHub && { mode: 'mindshub', model }) };
      result = await host.startCodingTerminal(startedFor, opts, term.cols, term.rows);
    } catch (err) {
      result = { ok: false, reason: err?.message || String(err) };
    }
    settleStart(startedFor, result);
  };

  async function closeTerminal() {
    setClosing(true);
    try {
      await host.killCodingTerminal(taskId);
      if (viewTaskRef.current !== taskId) return;
      focusRelaunchRef.current = true;
      setRunning(false);
      setMode(null);
      setNotice(null);
      setError(null);
      setGrant('hidden');
      termRef.current?.reset();
    } catch {
      if (viewTaskRef.current === taskId) setError({ code: 'closeFailed' });
    } finally {
      if (viewTaskRef.current === taskId) setClosing(false);
    }
  }

  return (
    <div className="relative flex-1 min-h-0 min-w-0 flex flex-col">
      {error && (
        <div className="flex-shrink-0 px-4 py-2 text-sm text-danger bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] border-b border-solid border-line">
          {refusalText(error)}
        </div>
      )}
      {mode && Object.hasOwn(ENDED_KEYS, mode) ? (
        <div role="status" className="flex-shrink-0 px-4 py-2 text-sm text-ink-1 bg-surface-2 border-b border-solid border-line">
          {t(ENDED_KEYS[mode])}
        </div>
      ) : notice && noticeKeys[notice] && (
        <div role="status" className="flex-shrink-0 px-4 py-2 text-sm text-ink-2 bg-surface-2 border-b border-solid border-line">
          {t(noticeKeys[notice])}
        </div>
      )}
      {running && hosted && (
        <div className="flex-shrink-0 px-4 py-2 border-b border-solid border-line">
          <Button size="sm" onClick={closeTerminal} disabled={closing}>{t('codingTerminal.close')}</Button>
        </div>
      )}
      {running === false && (
        <div className="flex-shrink-0 px-4 py-3 flex flex-wrap items-center gap-3 border-b border-solid border-line">
          <Button ref={relaunchOwnRef} variant="primary" size="sm" onClick={() => relaunch(false)} disabled={starting}>
            {t('codingTerminal.relaunchOwn')}
          </Button>
          {grant !== 'hidden' && (
            <Button size="sm" onClick={() => relaunch(true)} disabled={starting || grant !== 'allowed' || !savedModel}>
              {t('codingTerminal.relaunchMindsHub')}
            </Button>
          )}
          {grantHint && <span className="text-sm text-ink-3">{t(grantHint)}</span>}
        </div>
      )}
      {exited != null && (
        <div className="flex-shrink-0 px-4 py-2 text-sm text-ink-3 bg-surface-2 border-b border-solid border-line">
          {t('codingTerminal.exited', { code: exited })}
        </div>
      )}
      {/* xterm.css hardcodes .xterm-viewport's background to #000, which
          would defeat theme.background: 'transparent' above — this is the
          one rule from a third-party stylesheet that genuinely needs
          !important to override cleanly. */}
      <style>{'.xterm-viewport { background-color: transparent !important; }'}</style>
      <div ref={containerRef} className="flex-1 min-h-0 min-w-0 px-3 py-2 bg-transparent" />
    </div>
  );
}
