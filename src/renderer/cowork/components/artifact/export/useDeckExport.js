/*
 * A slide deck's Export in the viewer: which formats it lists, and starting
 * one. PDF posts `print` to the preview frame. PowerPoint and Google Slides
 * send a prompt to the deck's chat in the background, as a comment repair
 * does.
 *
 * The copy the agent makes and the message under the button outlive this hook,
 * which goes away with the viewer's content on every close: they live in
 * `copies` (useDeckCopies), owned by the viewer's host. Both belong to one
 * deck: another deck shows neither.
 */
import { useEffect, useState } from 'react';
import { fetchDatasources, fetchOAuthCatalogue } from '../../../api';
import { host } from '../../../../platform/host';
import { saveArtifactFile } from '../../../lib/artifactDownload';
import { trackDataSourceConnected } from '../../../lib/analytics';
import { connectViaWebRedirect } from '../../../lib/connectViaWebRedirect';
import { reportDownloaded } from '../../../lib/artifactShareAnalytics';
import {
  artifactDeckExports, deckCopyPrompt, driveCannotConnect, isAgentDeckExport,
} from '../../../lib/deckExport';
import { postPreviewPrint } from '../usePreviewView';
import { tr } from './useDeckCopies';

/** How long Google Slides waits for the Drive answer before it is offered anyway. */
const DRIVE_CHECK_MS = 5_000;

/**
 * @param {{
 *   artifact: { id?: string, slug?: string, projectId?: string } | null,
 *   workspace: { capabilities?: object | null } | null,
 *   iframeRef: { current: HTMLIFrameElement | null },
 *   chatLive: boolean,
 *   canStartCopy: boolean,
 *   startCopy: (prompt: string, extra: { recount: (count: number) => void, onTarget: (chatId: string) => void }) => Promise<boolean>,
 *   countInChat: (prompt: string) => number,
 *   copies: import('./useDeckCopies').DeckCopies,
 * }} opts
 */
export function useDeckExport({
  artifact, workspace, iframeRef, chatLive, canStartCopy, startCopy, countInChat, copies,
}) {
  const { copyState, setCopy, noticeState, setNotice, setChecking } = copies;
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
  const copy = copyState?.deckId === deckId ? copyState : null;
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
