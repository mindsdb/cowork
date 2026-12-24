/*
 * The slide deck copies the agent makes for Export, followed for as long as
 * the viewer's host is mounted: closing the viewer or showing another deck
 * doesn't lose a copy, its message, or the check of an earlier file.
 *
 * A copy is followed by its chat's id, whatever chat the viewer shows
 * meanwhile (none, another deck's, a busy chat that queues the prompt): it is
 * being made until its own turn has ended, and that turn says how it went
 * (deckCopyOutcome). The file lands in the chat and Live Artifacts either way.
 */
import { useEffect, useState } from 'react';
import { useConversationTranscript } from '../../../lib/chatTranscriptContext';
import i18n from '../../../../lib/i18n';
import { fetchArtifacts } from '../../../api';
import { currentEarlierCopy, deckCopyOutcome } from '../../../lib/deckExport';

export const tr = (key, vars) => i18n.t(`deckExport.${key}`, { ns: 'artifacts', ...vars });

/** How long a message without an action stays under the button. */
const NOTICE_MS = 6_000;
/** A copy whose chat this host can't see ends here, with a pointer to the chat. */
const UNSEEN_COPY_MS = 10 * 60_000;

/**
 * @typedef {{ deckId: string, deckSlug?: string, projectId?: string, format: string, prompt: string, before: number, chatId?: string, sawTurn?: boolean }} DeckCopy
 * @typedef {{ deckId: string, tone: 'info' | 'error', text: string, download?: object, slidesUrl?: string, retry?: string, connectDrive?: boolean }} DeckNotice
 * @typedef {ReturnType<typeof useDeckCopies>} DeckCopies
 */

/**
 * @param {{ chatTranscript: import('../../../lib/chatTranscriptContext').ChatTranscript | null }} opts
 *   The chat the host sits in, or null outside a chat.
 */
export function useDeckCopies({ chatTranscript }) {
  const [copyState, setCopy] = useState(/** @type {DeckCopy | null} */ (null));
  const [noticeState, setNotice] = useState(/** @type {DeckNotice | null} */ (null));
  // A finished copy whose earlier file is being checked against the deck.
  const [checking, setChecking] = useState(/** @type {{ done: DeckCopy, outcome: ReturnType<typeof deckCopyOutcome> } | null} */ (null));
  // The copy's own chat, from the app's task state when the host sits in
  // another one or none; the host's chat when that is the same one.
  const copyTranscript = useConversationTranscript(copyState?.chatId || null);
  const copyMessages = copyTranscript?.messages
    ?? (!copyState?.chatId || String(chatTranscript?.conversationId || '') === copyState.chatId
      ? chatTranscript?.messages || null
      : null);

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
    if (!noticeState || noticeState.download || noticeState.slidesUrl || noticeState.retry || noticeState.connectDrive) return undefined;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [noticeState]);

  // A chat this host can't see never reports its turn: stop showing the copy
  // as running, and point at the chat, where it still arrives.
  useEffect(() => {
    if (!copyState) return undefined;
    const timer = window.setTimeout(() => {
      setCopy(null);
      setNotice({ deckId: copyState.deckId, tone: 'info', text: tr('inChat') });
    }, UNSEEN_COPY_MS);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  return { copyState, setCopy, noticeState, setNotice, setChecking };
}
