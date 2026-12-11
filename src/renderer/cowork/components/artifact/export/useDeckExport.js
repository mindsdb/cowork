/*
 * The state of a slide deck's Export in the viewer: which formats it lists,
 * the copy the agent is making, and the message under the button.
 *
 * PDF posts `print` to the preview frame. PowerPoint and Google Slides send
 * a prompt to the deck's chat in the background, as a comment repair does,
 * and follow that chat by its id, whatever chat the viewer shows meanwhile
 * (closed, another deck, a busy chat that queues the prompt): the copy is
 * being made until its own turn has ended, and that turn says how it went
 * (deckCopyOutcome). The file lands in the chat and Live Artifacts whether or
 * not the viewer is still open.
 * Both the copy and the message belong to one deck: another deck in the same
 * viewer shows neither.
 */
import { useEffect, useState } from 'react';
import { useConversationTranscript } from '../../../lib/chatTranscriptContext';
import i18n from '../../../../lib/i18n';
import { fetchArtifacts, fetchDatasources, fetchOAuthCatalogue } from '../../../api';
import { host } from '../../../../platform/host';
import { saveArtifactFile } from '../../../lib/artifactDownload';
import { trackDataSourceConnected } from '../../../lib/analytics';
import { connectViaWebRedirect } from '../../../lib/connectViaWebRedirect';
import { reportDownloaded } from '../../../lib/artifactShareAnalytics';
import {
  artifactDeckExports, currentEarlierCopy, deckCopyOutcome, deckCopyPrompt, driveCannotConnect, isAgentDeckExport,
} from '../../../lib/deckExport';
import { postPreviewPrint } from '../usePreviewView';

const tr = (key, vars) => i18n.t(`deckExport.${key}`, { ns: 'artifacts', ...vars });

/** How long Google Slides waits for the Drive answer before it is offered anyway. */
const DRIVE_CHECK_MS = 5_000;
/** How long a message without an action stays under the button. */
const NOTICE_MS = 6_000;
/** A copy whose chat this viewer can't see ends here, with a pointer to the chat. */
const UNSEEN_COPY_MS = 10 * 60_000;

/**
 * @typedef {{ deckId: string, deckSlug?: string, projectId?: string, format: string, prompt: string, before: number, chatId?: string, sawTurn?: boolean }} DeckCopy
 * @typedef {{ deckId: string, tone: 'info' | 'error', text: string, download?: object, slidesUrl?: string, retry?: string, connectDrive?: boolean }} DeckNotice
 */

/**
 * @param {{
 *   artifact: { id?: string, slug?: string, projectId?: string } | null,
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
  // Where Google Drive can't be connected (no Google sign-in set up, as on a
  // self-hosted install), Google Slides would end on a dead Connect button.
  // Held back until that is known, so a quick click can't reach it.
  const [drive, setDrive] = useState(/** @type {'unknown' | 'can' | 'cannot'} */ ('unknown'));
  const offered = artifactDeckExports(workspace, artifact);
  const listsSlides = offered.includes('google-slides');
  // A viewer with no agent to ask (a shared artifact's preview) can only print.
  const formats = offered
    .filter((format) => canStartCopy || !isAgentDeckExport(format))
    .filter((format) => format !== 'google-slides' || drive === 'can');
  const [copyState, setCopy] = useState(/** @type {DeckCopy | null} */ (null));
  const [noticeState, setNotice] = useState(/** @type {DeckNotice | null} */ (null));
  // A finished copy whose earlier file is being checked against the deck.
  const [checking, setChecking] = useState(/** @type {{ done: DeckCopy, outcome: ReturnType<typeof deckCopyOutcome> } | null} */ (null));
  const copy = copyState?.deckId === deckId ? copyState : null;
  // The copy's own chat, from the app's task state when the viewer follows
  // another one or none; the viewer's transcript when that is the same chat.
  const copyTranscript = useConversationTranscript(copyState?.chatId || null);
  const copyMessages = copyTranscript?.messages
    ?? (!copyState?.chatId || String(chatConversationId || '') === copyState.chatId ? chatMessages : null);
  const notice = noticeState?.deckId === deckId ? noticeState : null;

  const exportAs = async (format) => {
    setNotice(null);
    if (!isAgentDeckExport(format)) {
      const win = iframeRef.current?.contentWindow;
      if (!win) {
        setNotice({ deckId, tone: 'error', text: tr('printUnavailable') });
        return;
      }
      postPreviewPrint(win);
      reportDownloaded(artifact, { entry: 'viewer', kind: 'deck_export', format });
      return;
    }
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
      if (!connected) {
        setNotice({ deckId, tone: 'info', text: tr('connectDrive'), connectDrive: true });
        return;
      }
    }
    const prompt = deckCopyPrompt(artifact, format);
    // A check still running on an earlier copy no longer has a message to give.
    setChecking(null);
    setCopy({
      deckId, deckSlug: String(artifact?.slug || ''), projectId: artifact?.projectId || undefined,
      format, prompt, before: countInChat(prompt),
    });
    const update = (change) => setCopy((current) => (current?.prompt === prompt ? { ...current, ...change } : current));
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
      setCopy(null);
      setNotice({ deckId, tone: 'error', text: tr('couldNotStart') });
      return;
    }
    reportDownloaded(artifact, { entry: 'viewer', kind: 'deck_export', format });
    setNotice({ deckId, tone: 'info', text: tr('started') });
  };

  /** The message a finished copy leaves, from its turn, as data; null while it runs. */
  const finished = (done, outcome) => {
    if (outcome.status === 'pending') return null;
    if (done.format === 'google-slides' && outcome.slidesUrl) {
      return {
        deckId: done.deckId, tone: 'info', text: tr('readyGoogleSlides'),
        slidesUrl: outcome.slidesUrl, download: outcome.card,
      };
    }
    if (outcome.status === 'ready') {
      // Google Slides that ended without a link: Drive wasn't reached, and the
      // skill delivered the PowerPoint instead.
      const text = tr(done.format === 'google-slides' ? 'slidesNotMade' : 'readyPptx');
      return { deckId: done.deckId, tone: 'info', text, download: outcome.card };
    }
    if (outcome.status === 'failed') {
      return { deckId: done.deckId, tone: 'error', text: tr('failed'), retry: done.format };
    }
    return { deckId: done.deckId, tone: 'info', text: tr('inChat') };
  };

  /** Connects Google Drive from the notice's button, within its click. */
  const connectDrive = async () => {
    setNotice(null);
    try {
      if (host.isWeb) {
        await connectViaWebRedirect('google_drive', 'Google Drive');
      } else {
        const result = await host.oauthConnect({ engine: 'google_drive', name: '' });
        if (!result?.ok) throw new Error(result?.reason || 'not connected');
        trackDataSourceConnected('google_drive');
      }
      setNotice({ deckId, tone: 'info', text: tr('driveConnected') });
    } catch {
      setNotice({ deckId, tone: 'error', text: tr('driveNotConnected') });
    }
  };

  /** A ready copy's Open in Google Slides and Download, from the notice's data. */
  const actionsOf = (shown) => {
    const actions = [];
    if (shown?.slidesUrl) {
      const url = shown.slidesUrl;
      actions.push({ label: tr('openGoogleSlides'), primary: true, onClick: () => { void host.openExternal(url); } });
    }
    if (shown?.download) {
      const card = shown.download;
      actions.push({
        label: tr('download'),
        onClick: () => {
          setNotice(null);
          void saveArtifactFile(card).then((saved) => {
            if (!saved) setNotice({ deckId: shown.deckId, tone: 'error', text: tr('notSaved') });
          });
        },
      });
    }
    return actions;
  };

  // Read as it renders: the copy ends when its own turn has. An ending counts
  // only once this copy's turn was seen running, so an earlier copy's finished
  // turn with the same prompt (read before the chat had loaded) can't end it.
  if (copyState) {
    const outcome = deckCopyOutcome(copyMessages, copyState.prompt, copyState.before);
    if (outcome.running && !copyState.sawTurn) {
      setCopy({ ...copyState, sawTurn: true });
    } else if (outcome.status !== 'pending' && copyState.sawTurn) {
      setCopy(null);
      if (outcome.earlier) setChecking({ done: copyState, outcome });
      else setNotice(finished(copyState, outcome));
    }
  }

  // A turn that changed no file may have found the earlier copy up to date:
  // offered only when the server's copy is newer than the deck's last change.
  useEffect(() => {
    if (!checking) return undefined;
    let live = true;
    const { done, outcome } = checking;
    // Against the deck the copy was asked for, which the viewer may no longer show.
    fetchArtifacts({ projectId: done.projectId })
      .then((list) => currentEarlierCopy(list, done.deckSlug || '', outcome.earlier?.slug || ''))
      .catch(() => null)
      .then((current) => {
        if (!live) return;
        setChecking(null);
        setNotice(finished(done, current ? { ...outcome, status: 'ready', card: current } : outcome));
      });
    return () => { live = false; };
  }, [checking]);

  useEffect(() => {
    if (!listsSlides) return undefined;
    let live = true;
    // A list that can't be read leaves Google Slides offered, as before. A
    // Drive connection the catalogue doesn't count (a service account) keeps it.
    const decide = async () => {
      if (!driveCannotConnect(await fetchOAuthCatalogue())) return 'can';
      const { connections } = await fetchDatasources();
      return (connections || []).some((c) => c.engine === 'google_drive') ? 'can' : 'cannot';
    };
    // An answer that never comes offers it too, as a failed read does.
    const timer = window.setTimeout(() => { if (live) setDrive('can'); }, DRIVE_CHECK_MS);
    Promise.resolve()
      .then(decide)
      .catch(() => 'can')
      .then((answer) => { if (live) { window.clearTimeout(timer); setDrive(answer); } });
    return () => { live = false; window.clearTimeout(timer); };
  }, [listsSlides]);

  useEffect(() => {
    if (!noticeState || noticeState.download || noticeState.slidesUrl || noticeState.retry || noticeState.connectDrive) return undefined;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [noticeState]);

  // A chat this viewer doesn't follow never reports its turn: stop showing
  // the copy as running, and point at the chat, where it still arrives.
  useEffect(() => {
    if (!copyState) return undefined;
    const timer = window.setTimeout(() => {
      setCopy(null);
      setNotice({ deckId: copyState.deckId, tone: 'info', text: tr('inChat') });
    }, UNSEEN_COPY_MS);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  return {
    formats,
    making: copy ? copy.format : null,
    chatBusy: chatLive,
    notice: notice ? {
      tone: notice.tone,
      text: notice.text,
      actions: notice.connectDrive
        ? [
          { label: tr('connectDriveButton'), primary: true, onClick: () => { void connectDrive(); } },
          { label: tr('pptxInstead'), disabled: chatLive, onClick: () => { void exportAs('pptx'); } },
        ]
        : notice.retry
          ? [{ label: tr('tryAgain'), disabled: chatLive, onClick: () => { void exportAs(notice.retry); } }]
          : actionsOf(notice),
    } : null,
    onExport: (format) => { void exportAs(format); },
  };
}
