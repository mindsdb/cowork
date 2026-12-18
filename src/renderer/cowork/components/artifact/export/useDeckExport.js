/*
 * The state of a slide deck's export menu in the viewer: a row per format
 * with what it says and does, the copy the agent is making, and the message
 * a copy leaves, which the Share dialog shows as a row of its own.
 *
 * PDF posts `print` to the preview frame. PowerPoint and Google Slides send
 * a prompt to the deck's chat in the background, as a comment repair does,
 * and follow that chat by its id, whatever chat the viewer shows meanwhile
 * (closed, another deck, a busy chat that queues the prompt): the copy is
 * being made until its own turn has ended, and that turn says how it went
 * (deckCopyOutcome). The file lands in the chat and Live Artifacts whether or
 * not the viewer is still open.
 *
 * Each deck's copies are kept in this browser (deckCopiesSnapshot), so a
 * reload still shows a copy being made, and a later visit still offers a
 * finished one while it is newer than the deck. Messages belong to one deck:
 * another deck in the same viewer shows none.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useConversationTranscript } from '../../../lib/chatTranscriptContext';
import i18n from '../../../../lib/i18n';
import { fetchArtifacts, fetchDatasources, fetchOAuthCatalogue } from '../../../api';
import { host } from '../../../../platform/host';
import { saveArtifactFile } from '../../../lib/artifactDownload';
import { trackDataSourceConnected } from '../../../lib/analytics';
import { connectViaWebRedirect } from '../../../lib/connectViaWebRedirect';
import { reportDownloaded } from '../../../lib/artifactShareAnalytics';
import { isHeldBy, leftQueueAt, leftQueueWhy, onQueueDropped, PAGE_ID, pageAlive, subscribeHeld, watchQueued } from '../../../lib/queueDrops';
import { TURN_NOT_SENT, TURN_STOPPED, waitForTurnEnd } from '../../../lib/voice/turnEnds';
import {
  AGENT_DECK_EXPORTS, artifactDeckExports, currentEarlierCopy, deckCopiesSnapshot, deckCopyIsCurrent, deckCopyOutcome,
  deckCopyPrompt, deckRowState, driveCannotConnect, isAgentDeckExport, settleDeckCopy, subscribeDeckCopies,
  updateDeckCopies,
} from '../../../lib/deckExport';
import { postPreviewPrint } from '../usePreviewView';

const tr = (key, vars) => i18n.t(`deckExport.${key}`, { ns: 'artifacts', ...vars });

/** How long Google Slides waits for the Drive answer before it is offered anyway. */
const DRIVE_CHECK_MS = 5_000;
/** How long a message without an action stays. */
const NOTICE_MS = 6_000;
/** A copy sent to a chat that never shows it here ends here, with a pointer to the chat. */
const UNSEEN_COPY_MS = 10 * 60_000;
/** A finished copy's message shows only in the visit it finished in. */
const VISIT_STARTED_AT = Date.now();
/** How often a viewer asks whether the page holding a queued copy is still open. */
const OWNER_CHECK_MS = 5_000;
/** The time, for handlers and timers; never read while rendering. */
const now = () => Date.now();

/**
 * Where an export was started, for analytics: Export in the Share dialog,
 * Export in the header (no Share button), Web's download menu, Desktop's
 * Open menu.
 *
 * @typedef {'share' | 'header' | 'download_menu' | 'open_menu'} DeckExportEntry
 * @typedef {import('../../../lib/deckExport').DeckCopyRecord} DeckCopyRecord
 * @typedef {import('../../../lib/deckExport').DeckExportFormat} DeckExportFormat
 * @typedef {{ deckId: string, at: number, tone: 'info' | 'success' | 'error', text: string, busy?: boolean, connectDrive?: boolean, entry?: DeckExportEntry }} DeckNotice
 * @typedef {{ format: DeckExportFormat, state: 'instant' | 'making' | 'waiting' | 'ready' | 'failed' | 'nodrive' | 'busy' | 'new' }} DeckRow
 */

/** Ends the deck's running copy of `format` the way its turn ended, if it is still that one. */
function finishCopy(deckId, record, outcome) {
  updateDeckCopies(deckId, (stored) => (
    stored[record.format]?.status === 'running' && stored[record.format].startedAt === record.startedAt
      ? { ...stored, ...settleDeckCopy(stored[record.format], outcome, Date.now()) }
      : stored
  ));
}

/**
 * @param {{
 *   artifact: { id?: string, slug?: string, projectId?: string, mtime?: unknown } | null,
 *   workspace: { capabilities?: object | null } | null,
 *   iframeRef: { current: HTMLIFrameElement | null },
 *   chatLive: boolean,
 *   chatMessages: object[] | null,
 *   chatConversationId: string | null,
 *   canStartCopy: boolean,
 *   startCopy: (prompt: string, extra: { recount: (count: number) => void, onTarget: (chatId: string) => void }) => Promise<boolean>,
 *   countInChat: (prompt: string) => number,
 * }} opts
 */
export function useDeckExport({
  artifact, workspace, iframeRef, chatLive, chatMessages, chatConversationId, canStartCopy, startCopy, countInChat,
}) {
  const deckId = String(artifact?.id || '');
  const deckSlug = String(artifact?.slug || '');
  const projectId = artifact?.projectId || undefined;
  // Where Google Drive can't be connected (no Google sign-in set up, as on a
  // self-hosted install), Google Slides would end on a dead Connect button.
  // Held back until that is known, so a quick click can't reach it.
  const [drive, setDrive] = useState(/** @type {{ can: 'unknown' | 'can' | 'cannot', connected: boolean }} */ ({ can: 'unknown', connected: true }));
  const offered = artifactDeckExports(workspace, artifact);
  const listsSlides = offered.includes('google-slides');
  // A viewer with no agent to ask (a shared artifact's preview) can only print.
  const formats = offered
    .filter((format) => canStartCopy || !isAgentDeckExport(format))
    .filter((format) => format !== 'google-slides' || drive.can === 'can');

  const copies = useSyncExternalStore(subscribeDeckCopies, () => deckCopiesSnapshot(deckId));
  const running = AGENT_DECK_EXPORTS.map((format) => copies[format]).find((record) => record?.status === 'running') || null;
  const runningKey = running ? `${deckId}:${running.format}:${running.startedAt}` : '';

  // The copy this visit started, and whether its turn was seen running.
  const [startedHere, setStartedHere] = useState('');
  const [seen, setSeen] = useState('');
  const [localNotice, setLocalNotice] = useState(/** @type {DeckNotice | null} */ (null));
  // Which finished copies are newer than the deck, by format; null until known.
  const [current, setCurrent] = useState(/** @type {{ key: string, formats: Partial<Record<DeckExportFormat, boolean>> } | null} */ (null));

  // The copy's own chat, from the app's task state when the viewer follows
  // another one or none; the viewer's transcript when that is the same chat.
  const copyTranscript = useConversationTranscript(running?.chatId || null);
  const copyMessages = copyTranscript?.messages
    ?? (!running?.chatId || String(chatConversationId || '') === running.chatId ? chatMessages : null);

  // How the running copy's turn stands. A copy started in this visit ends
  // only once its turn was seen running, so an earlier copy's finished turn
  // with the same prompt, read before the chat had loaded, can't end it. One
  // kept from before a reload ends on what the chat shows.
  const outcome = useMemo(
    () => (running && copyMessages ? deckCopyOutcome(copyMessages, running.prompt, running.before) : null),
    [running, copyMessages],
  );
  let ending = null;
  if (outcome?.running) {
    if (seen !== runningKey) setSeen(runningKey);
  } else if (outcome && outcome.status !== 'pending' && (seen === runningKey || startedHere !== runningKey)) {
    ending = outcome;
  }
  useEffect(() => {
    if (!ending || !running) return undefined;
    // A turn that changed no file may have found the earlier copy up to date:
    // offered only when the server's copy is newer than the deck's last change.
    if (!ending.earlier) {
      finishCopy(deckId, running, ending);
      return undefined;
    }
    let live = true;
    fetchArtifacts({ projectId })
      .then((list) => currentEarlierCopy(list, deckSlug, ending.earlier?.slug || ''))
      .catch(() => null)
      .then((found) => {
        if (live) finishCopy(deckId, running, found ? { ...ending, status: 'ready', card: found } : ending);
      });
    return () => { live = false; };
  }, [ending, running, deckId, deckSlug, projectId]);

  /** @param {DeckExportFormat} format @param {DeckExportEntry} entry */
  const exportAs = async (format, entry) => {
    const at = now();
    setLocalNotice(null);
    if (!isAgentDeckExport(format)) {
      const win = iframeRef.current?.contentWindow;
      if (!win) {
        setLocalNotice({ deckId, at, tone: 'error', text: tr('printUnavailable'), entry });
        return;
      }
      postPreviewPrint(win);
      reportDownloaded(artifact, { entry: 'viewer', kind: 'deck_export', format, exportFrom: entry });
      return;
    }
    // One copy at a time: the deck's chat runs one turn at a time.
    if (running) return;
    // Google Slides lands in the person's Drive: without a connection, offer
    // to connect it or to take the PowerPoint. After connecting they pick
    // Google Slides again. A list that can't be read doesn't stop the copy:
    // the skill delivers the .pptx when Drive isn't there.
    if (format === 'google-slides') {
      let connected;
      try {
        const { connections } = await fetchDatasources();
        connected = (connections || []).some((c) => c.engine === 'google_drive');
      } catch {
        connected = true;
      }
      setDrive((was) => ({ ...was, connected }));
      // Another copy may have started while Drive was being checked.
      if (AGENT_DECK_EXPORTS.some((other) => deckCopiesSnapshot(deckId)[other]?.status === 'running')) return;
      if (!connected) {
        setLocalNotice({ deckId, at, tone: 'info', text: tr('connectDrive'), connectDrive: true, entry });
        return;
      }
    }
    const prompt = deckCopyPrompt(artifact, format);
    const id = deckId;
    /** @type {DeckCopyRecord} */
    const record = {
      format, status: 'running', prompt, before: countInChat(prompt), startedAt: now(), entry, page: PAGE_ID,
    };
    updateDeckCopies(id, (stored) => ({ ...stored, [format]: record }));
    setStartedHere(`${id}:${format}:${record.startedAt}`);
    const update = (change) => updateDeckCopies(id, (stored) => (
      stored[format]?.status === 'running' && stored[format].startedAt === record.startedAt
        ? { ...stored, [format]: { ...stored[format], ...change } }
        : stored
    ));
    watchQueued(prompt);
    let started;
    try {
      started = await startCopy(prompt, {
        // The chat it goes to may hold earlier copies the count above did not see.
        recount: (count) => update({ before: Number(count) || 0 }),
        onTarget: (chatId) => update({ chatId: String(chatId) }),
      });
    } catch {
      started = false;
    }
    if (!started) {
      updateDeckCopies(id, (stored) => {
        if (stored[format]?.startedAt !== record.startedAt) return stored;
        const { [format]: _dropped, ...rest } = stored;
        return rest;
      });
      setLocalNotice({ deckId: id, at: now(), tone: 'error', text: tr('couldNotStart'), entry });
      return;
    }
    update({ started: true });
    reportDownloaded(artifact, { entry: 'viewer', kind: 'deck_export', format, exportFrom: entry, copyAction: 'make' });
    setLocalNotice({ deckId: id, at: now(), tone: 'info', text: tr('started'), busy: true, entry });
  };

  /** Connects Google Drive from a button, within its click. @param {DeckExportEntry} entry */
  const connectDrive = async (entry) => {
    setLocalNotice(null);
    try {
      if (host.isWeb) {
        await connectViaWebRedirect('google_drive', 'Google Drive');
      } else {
        const result = await host.oauthConnect({ engine: 'google_drive', name: '' });
        if (!result?.ok) throw new Error(result?.reason || 'not connected');
        trackDataSourceConnected('google_drive');
      }
      setDrive((was) => ({ ...was, connected: true }));
      setLocalNotice({ deckId, at: now(), tone: 'success', text: tr('driveConnected'), entry });
    } catch {
      setLocalNotice({ deckId, at: now(), tone: 'error', text: tr('driveNotConnected'), entry });
    }
  };

  /** @param {object} card @param {DeckExportFormat} format @param {DeckExportEntry} entry */
  const download = (card, format, entry) => {
    void saveArtifactFile(card).then((saved) => {
      if (saved) reportDownloaded(artifact, { entry: 'viewer', kind: 'deck_export', format, exportFrom: entry, copyAction: 'download' });
      else setLocalNotice({ deckId, at: now(), tone: 'error', text: tr('notSaved'), entry });
    });
  };
  /** @param {string} url @param {DeckExportEntry} entry */
  const openSlides = (url, entry) => {
    reportDownloaded(artifact, { entry: 'viewer', kind: 'deck_export', format: 'google-slides', exportFrom: entry, copyAction: 'open' });
    void host.openExternal(url);
  };

  // The newest message a copy of this deck left in this visit, not yet used or closed.
  const finishedResult = AGENT_DECK_EXPORTS
    .map((format) => copies[format]?.result)
    .filter((result) => result && !result.dismissed && result.at >= VISIT_STARTED_AT)
    .sort((a, b) => b.at - a.at)[0] || null;
  const local = localNotice?.deckId === deckId ? localNotice : null;
  // A plain message from a click gives way to a copy that finished after it;
  // "being made" gives way as soon as the copy is no longer running.
  const shownLocal = local && !(local.busy && !running) && (!finishedResult || local.at > finishedResult.at) ? local : null;
  const shown = shownLocal || finishedResult;
  const hasAction = !!(shown && (shownLocal
    ? shownLocal.connectDrive
    : finishedResult.card || finishedResult.slidesUrl || finishedResult.retry));
  const dismiss = useCallback(() => {
    setLocalNotice(null);
    updateDeckCopies(deckId, (stored) => {
      let changed = false;
      const next = { ...stored };
      for (const format of AGENT_DECK_EXPORTS) {
        if (next[format]?.result && !next[format].result.dismissed) {
          next[format] = { ...next[format], result: { ...next[format].result, dismissed: true } };
          changed = true;
        }
      }
      return changed ? next : stored;
    });
  }, [deckId]);
  const dismissImmediate = useCallback(() => setLocalNotice(null), []);
  // A message without a button goes after a few seconds; one with a button
  // stays until it is used or closed. "Being made" stays while it is.
  const shownKey = shown ? `${deckId}:${shown.at}:${shown.text}` : '';
  const autoHides = !!shown && !hasAction && !(shownLocal?.busy);
  useEffect(() => {
    if (!autoHides) return undefined;
    const timer = window.setTimeout(dismiss, NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [shownKey, autoHides, dismiss]);

  // Which finished copies are still newer than the deck: read again when a
  // copy finishes or the deck changes, never trusted from an earlier visit.
  const readyKey = AGENT_DECK_EXPORTS
    .map((format) => (copies[format]?.status === 'ready' ? `${format}@${copies[format].finishedAt}` : ''))
    .join('|');
  const checkKey = `${deckId}|${artifact?.mtime ?? ''}|${readyKey}`;
  const anyReady = AGENT_DECK_EXPORTS.some((format) => copies[format]?.status === 'ready');
  useEffect(() => {
    if (!anyReady) return undefined;
    let live = true;
    const stored = deckCopiesSnapshot(deckId);
    fetchArtifacts({ projectId })
      .catch(() => null)
      .then((list) => {
        if (!live) return;
        /** @type {Partial<Record<DeckExportFormat, boolean>>} */
        const formatsNow = {};
        for (const format of AGENT_DECK_EXPORTS) {
          const record = stored[format];
          // A list that can't be read says nothing about the deck: the copy stays offered.
          if (record?.status === 'ready') formatsNow[format] = list ? deckCopyIsCurrent(record, list, deckSlug) : true;
        }
        setCurrent({ key: checkKey, formats: formatsNow });
      });
    return () => { live = false; };
  }, [checkKey, anyReady, deckId, deckSlug, projectId]);
  const currentFormats = current?.key === checkKey ? current.formats : {};

  useEffect(() => {
    if (!listsSlides) return undefined;
    let live = true;
    // A list that can't be read leaves Google Slides offered, as before. A
    // Drive connection the catalogue doesn't count (a service account) keeps it.
    const decide = async () => {
      const [catalogue, datasources] = await Promise.all([
        fetchOAuthCatalogue(),
        fetchDatasources().catch(() => null),
      ]);
      const connected = datasources ? (datasources.connections || []).some((c) => c.engine === 'google_drive') : true;
      if (!driveCannotConnect(catalogue)) return { can: 'can', connected };
      return { can: connected ? 'can' : 'cannot', connected };
    };
    // An answer that never comes offers it too, as a failed read does.
    const timer = window.setTimeout(() => { if (live) setDrive({ can: 'can', connected: true }); }, DRIVE_CHECK_MS);
    Promise.resolve()
      .then(decide)
      .catch(() => ({ can: 'can', connected: true }))
      .then((answer) => { if (live) { window.clearTimeout(timer); setDrive(/** @type {any} */ (answer)); } });
    return () => { live = false; window.clearTimeout(timer); };
  }, [listsSlides]);

  const promptInChat = !!outcome && (outcome.running || outcome.status !== 'pending');
  const followsChat = !!copyMessages;

  // Whether the copy waits in the queue of the page that started it (a busy
  // chat), as that page's queue last said: read from the queue, never from
  // what a chat shows, since another tab never sees a turn it didn't start
  // and a chat known only from the task list shows no messages at all.
  const ownerPage = running?.page;
  const ownerPrompt = running?.prompt || '';
  const held = useSyncExternalStore(subscribeHeld, () => !!ownerPage && isHeldBy(ownerPage, ownerPrompt));
  const leftAt = useSyncExternalStore(subscribeHeld, () => leftQueueAt(ownerPage, ownerPrompt));
  const leftWhy = useSyncExternalStore(subscribeHeld, () => leftQueueWhy(ownerPage, ownerPrompt));
  // Left the queue without running as its own turn, as the queue's page
  // stored it: dropped or not sent, it fails; taken into the running turn, it
  // is made there. Read by whichever viewer opens next, since the viewer is
  // usually closed when the queue changes.
  useEffect(() => {
    // Only a reason stored for this copy: another tab may see a new copy's
    // record before the queue's page has cleared the last one's reason.
    if (running && !held && leftWhy && leftAt >= running.startedAt) {
      finishCopy(deckId, running, { status: leftWhy === 'taken' ? 'done' : 'failed' });
    }
  }, [running, held, leftWhy, leftAt, deckId]);
  const elsewhere = !!ownerPage && ownerPage !== PAGE_ID;
  // For a copy another page holds: whether that page is still open.
  const [owner, setOwner] = useState(/** @type {{ page: string, alive: boolean | null } | null} */ (null));
  useEffect(() => {
    if (!held || !elsewhere || !ownerPage) return undefined;
    let live = true;
    const check = () => {
      void pageAlive(ownerPage).then((alive) => { if (live) setOwner({ page: ownerPage, alive }); });
    };
    check();
    const timer = window.setInterval(check, OWNER_CHECK_MS);
    return () => { live = false; window.clearInterval(timer); };
  }, [held, elsewhere, ownerPage]);
  // undefined until the browser has answered; null when it can't tell.
  const ownerAlive = elsewhere ? (owner?.page === ownerPage ? owner.alive : undefined) : true;

  // Still queued in a page that is gone: its queue went with it, so nothing
  // will send the copy.
  const lostWithPage = !!running && held && ownerAlive === false && !promptInChat;
  useEffect(() => {
    if (lostWithPage && running) finishCopy(deckId, running, { status: 'failed' });
  }, [lostWithPage, running, deckId]);

  // A copy out of the queue whose turn this viewer never sees (a chat it
  // doesn't follow, or one not loaded) stops showing as running once it is
  // old enough, and points at the chat, where it still arrives. Measured from
  // when it left the queue (as its page stored it), else from when it
  // started, so neither a long wait in the queue nor a reload moves it. One
  // seen running stays, and so does one waiting in an open page's queue.
  const sent = !!running && !held && (!!running.started || elsewhere);
  const unseen = !!running && !promptInChat && (!held || ownerAlive === null);
  const unseenFrom = running ? Math.max(running.startedAt, leftAt) : 0;
  useEffect(() => {
    if (!unseen || !running) return undefined;
    const timer = window.setTimeout(
      () => finishCopy(deckId, running, { status: 'done' }),
      Math.max(0, unseenFrom + UNSEEN_COPY_MS - now()),
    );
    return () => window.clearTimeout(timer);
  }, [unseen, unseenFrom, running, deckId]);

  // Stop ends the copy's turn at once, sometimes before it wrote a reply to
  // read: the app reports every turn's end, and a stopped one says so. It was
  // the copy's turn when the chat shows the copy's prompt, or, for a chat this
  // viewer doesn't follow, once the copy was sent. One still queued ends when
  // Stop drops it from the queue (onQueueDropped), and runs if Stop left it
  // there (another tab's Stop, or one queued during the cancel). A queued
  // copy the chat then failed to send ("not sent") ends too.
  const stopsCopy = promptInChat || (!followsChat && sent);
  const notSentEndsCopy = followsChat && sent && !promptInChat;
  const endsRef = useRef({ stopsCopy: false, notSentEndsCopy: false });
  useEffect(() => { endsRef.current = { stopsCopy, notSentEndsCopy }; }, [stopsCopy, notSentEndsCopy]);
  useEffect(() => {
    if (!running?.chatId) return undefined;
    let waiting = null;
    let live = true;
    const wait = () => {
      waiting = waitForTurnEnd(running.chatId);
      void waiting.promise.then(({ error }) => {
        if (!live) return;
        const ends = endsRef.current;
        if ((error === TURN_STOPPED && ends.stopsCopy) || (error === TURN_NOT_SENT && ends.notSentEndsCopy)) {
          finishCopy(deckId, running, { status: 'failed' });
        } else {
          wait();
        }
      });
    };
    wait();
    return () => { live = false; waiting?.cancel(); };
  }, [running, deckId]);

  // A copy still waiting behind a busy chat ends when its message is taken
  // out of that chat's queue: removed, dropped by a Stop or a deleted chat,
  // it fails; taken into the running turn ("Add to task"), it is made there,
  // in the chat.
  useEffect(() => {
    if (!running) return undefined;
    return onQueueDropped(({ texts, taken }) => {
      if (texts.includes(running.prompt)) finishCopy(deckId, running, { status: taken ? 'done' : 'failed' });
    });
  }, [running, deckId]);

  const making = running ? running.format : null;
  /** @type {DeckRow[]} */
  const rows = formats.map((format) => {
    if (!isAgentDeckExport(format)) return { format, state: 'instant' };
    return {
      format,
      state: deckRowState({
        format,
        making,
        record: copies[format],
        current: currentFormats[format] === true,
        driveConnected: drive.connected,
        chatBusy: chatLive,
      }),
    };
  });
  // A copy this deck had that its last change made out of date.
  const edited = AGENT_DECK_EXPORTS.some((format) => copies[format]?.status === 'ready' && currentFormats[format] === false);
  // Someone who can only view the deck gets PDF and none of the copies.
  const viewOnly = formats.length > 0 && !formats.some(isAgentDeckExport) && !offered.includes('pptx');

  /**
   * What a click on a row does, from where it was clicked.
   *
   * @param {DeckExportFormat} format
   * @param {DeckExportEntry} entry
   */
  const choose = (format, entry) => {
    const row = rows.find((item) => item.format === format);
    const record = copies[format];
    if (row?.state === 'ready' && record) {
      if (format === 'google-slides' && record.slidesUrl) openSlides(record.slidesUrl, entry);
      else if (record.card) download(record.card, format, entry);
      return;
    }
    if (row?.state === 'nodrive') {
      void connectDrive(entry);
      return;
    }
    void exportAs(format, entry);
  };

  const busy = chatLive || !!running;
  /** @type {Array<{ label: string, onClick: () => void, primary?: boolean, disabled?: boolean }>} */
  let actions = [];
  if (shownLocal?.connectDrive) {
    actions = [
      { label: tr('pptxInstead'), disabled: busy, onClick: () => { void exportAs('pptx', shownLocal.entry || 'share'); } },
      { label: tr('connectDriveButton'), primary: true, onClick: () => { void connectDrive(shownLocal.entry || 'share'); } },
    ];
  } else if (!shownLocal && finishedResult?.retry) {
    const format = finishedResult.retry;
    // Counted where the failed copy was started: the message shows wherever that was.
    const from = copies[format]?.entry || 'share';
    actions = [{ label: tr('tryAgain'), primary: true, disabled: busy, onClick: () => { void exportAs(format, from); } }];
  } else if (!shownLocal && finishedResult) {
    const { card, slidesUrl } = finishedResult;
    const madeFrom = AGENT_DECK_EXPORTS.find((format) => copies[format]?.result === finishedResult);
    const from = (madeFrom && copies[madeFrom]?.entry) || 'share';
    if (card) actions.push({ label: tr('download'), primary: !slidesUrl, onClick: () => { dismiss(); download(card, 'pptx', from); } });
    if (slidesUrl) actions.push({ label: tr('openGoogleSlides'), primary: true, onClick: () => { dismiss(); openSlides(slidesUrl, from); } });
  }

  return {
    formats,
    rows,
    making,
    chatBusy: chatLive,
    edited,
    viewOnly,
    notice: shown ? {
      key: shownKey,
      tone: shown.tone,
      text: shownLocal ? shownLocal.text : tr(finishedResult.text),
      busy: !!shownLocal?.busy,
      actions,
      // A message a click just gave, and the way in it came from: one from a
      // menu outside Share shows where the click was, not only in Share.
      immediate: !!shownLocal && !shownLocal.busy,
      entry: shownLocal?.entry || null,
    } : null,
    dismissNotice: dismiss,
    dismissImmediate,
    onExport: choose,
  };
}
