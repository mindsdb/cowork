/*
 * The state of a slide deck's Export in the viewer: which formats it lists,
 * the copy the agent is making, and the message under the button.
 *
 * PDF posts `print` to the preview frame. PowerPoint and Google Slides send
 * a prompt to the deck's chat in the background, as a comment repair does,
 * and follow that chat: the copy is being made while its turn runs, and when
 * the turn ends the chat says how it went (deckCopyOutcome). The file lands
 * in the chat and Live Artifacts whether or not the viewer is still open.
 * Both the copy and the message belong to one deck: another deck in the same
 * viewer shows neither.
 */
import { useEffect, useState } from 'react';
import i18n from '../../../../lib/i18n';
import { saveArtifactFile } from '../../../lib/artifactDownload';
import { reportDownloaded } from '../../../lib/artifactShareAnalytics';
import {
  artifactDeckExports, deckCopyOutcome, deckCopyPrompt, isAgentDeckExport,
} from '../../../lib/deckExport';
import { postPreviewPrint } from '../usePreviewView';

const tr = (key, vars) => i18n.t(`deckExport.${key}`, { ns: 'artifacts', ...vars });

/** How long a message without an action stays under the button. */
const NOTICE_MS = 6_000;
/** A copy whose chat this viewer can't see ends here, with a pointer to the chat. */
const UNSEEN_COPY_MS = 10 * 60_000;

/**
 * @typedef {{ deckId: string, format: string, prompt: string, before: number, sawLive: boolean, ended?: boolean }} DeckCopy
 * @typedef {{ deckId: string, tone: 'info' | 'error', text: string, download?: object, retry?: string }} DeckNotice
 */

/**
 * @param {{
 *   artifact: { id?: string } | null,
 *   workspace: { capabilities?: object | null } | null,
 *   iframeRef: { current: HTMLIFrameElement | null },
 *   chatLive: boolean,
 *   chatMessages: object[] | null,
 *   startCopy: (prompt: string, extra: { recount: (count: number) => void }) => Promise<boolean>,
 *   countInChat: (prompt: string) => number,
 * }} opts
 */
export function useDeckExport({ artifact, workspace, iframeRef, chatLive, chatMessages, startCopy, countInChat }) {
  const deckId = String(artifact?.id || '');
  const formats = artifactDeckExports(workspace, artifact);
  const [copyState, setCopy] = useState(/** @type {DeckCopy | null} */ (null));
  const [noticeState, setNotice] = useState(/** @type {DeckNotice | null} */ (null));
  const [lastLive, setLastLive] = useState(chatLive);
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
    const prompt = deckCopyPrompt(artifact, format);
    setCopy({ deckId, format, prompt, before: countInChat(prompt), sawLive: false });
    let started;
    try {
      started = await startCopy(prompt, {
        // The chat it goes to may hold earlier copies the count above did not see.
        recount: (count) => setCopy((current) => (current?.prompt === prompt
          ? { ...current, before: Number(count) || 0 }
          : current)),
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

  /** The message a finished copy leaves, from the chat's turn, as data. */
  const finished = (done) => {
    const outcome = deckCopyOutcome(chatMessages, done.prompt, done.before);
    if (outcome.status === 'pending') return null;
    if (outcome.status === 'ready') {
      const text = tr(done.format === 'google-slides' ? 'readyGoogleSlides' : 'readyPptx');
      return { deckId: done.deckId, tone: 'info', text, download: outcome.card };
    }
    if (outcome.status === 'failed') {
      return { deckId: done.deckId, tone: 'error', text: tr('failed'), retry: done.format };
    }
    return { deckId: done.deckId, tone: 'info', text: tr('inChat') };
  };

  /** A ready copy's Download, from the notice's data. */
  const actionOf = (shown) => {
    if (shown?.download) {
      const card = shown.download;
      return {
        label: tr('download'),
        onClick: () => {
          setNotice(null);
          void saveArtifactFile(card).then((saved) => {
            if (!saved) setNotice({ deckId: shown.deckId, tone: 'error', text: tr('notSaved') });
          });
        },
      };
    }
    return undefined;
  };

  // The chat's turn starting and ending, read as it renders: a copy runs
  // from the turn it started until that turn is over.
  // The turn's last messages can reach the chat a render after it stops, so
  // an ended copy is read again until they are there.
  if (chatLive !== lastLive) {
    setLastLive(chatLive);
    if (copyState && chatLive) setCopy({ ...copyState, sawLive: true });
    if (copyState?.sawLive && !chatLive) setCopy({ ...copyState, ended: true });
  } else if (copyState?.ended) {
    const next = finished(copyState);
    if (next) {
      setCopy(null);
      setNotice(next);
    }
  }

  useEffect(() => {
    if (!noticeState || noticeState.download || noticeState.retry) return undefined;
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
      action: notice.retry
        ? { label: tr('tryAgain'), onClick: () => { void exportAs(notice.retry); } }
        : actionOf(notice),
    } : null,
    onExport: (format) => { void exportAs(format); },
  };
}
