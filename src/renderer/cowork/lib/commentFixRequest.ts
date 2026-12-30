// A comment sent to the agent from the Comments panel, as a message for the artifact's
// "Ask for a change" bar (ENG-4383): where the comment sits, then the thread,
// words only; the thread's images go with the message as attachments
// (lib/commentImages). The bar's request is capped at 4,000 characters
// (cowork-server quick edits), so a long thread is cut from its end.

import { parseCommentText } from './commentImages';
import { type CommentThread, threadReplies, threadText } from './commentsReducer';
import { pageBlockId } from '../components/doc/docComments';
import { parseTimeAnchor, timeScopeLine } from './videoTime';
import i18n from '../../lib/i18n';

export const MAX_REQUEST_CHARS = 4000;

type VideoScenes = Parameters<typeof timeScopeLine>[1];
const tr = (key: string, vars?: { quote: string } | { selector: string } | { scope: string }) => i18n.t(`quickEdit.comment.${key}`, { ns: 'artifacts', ...vars });

// The selector is a CSS path for a comment on an element, a JSON anchor (a
// text range, a doc's blocks) for one on a place, quoting the words picked
// there, or empty for one on the whole artifact. On a doc, a path made on the
// shared page names a block, which the agent gets by id with the request. On
// a video, a time anchor names the moment or range and the scenes it falls in
// ("At 0:12–0:15 (scene: Features)", ENG-6072).
export function anchorLine(selector: string | null | undefined, doc = false, scenes: VideoScenes = []) {
  if (!selector) return tr('onArtifact');
  const time = parseTimeAnchor(selector);
  if (time) return tr('onTime', { scope: timeScopeLine(time, scenes) });
  try {
    const anchor: unknown = JSON.parse(selector);
    if (anchor && typeof anchor === 'object') {
      return 'quote' in anchor && anchor.quote
        ? tr('onText', { quote: String(anchor.quote).replace(/\s+/g, ' ').slice(0, 300) })
        : tr('onArtifact');
    }
  } catch { /* a CSS path */ }
  if (doc && pageBlockId(selector)) return tr('onArtifact');
  return tr('onElement', { selector: String(selector).slice(0, 300) });
}

/**
 * The bar message for `thread`; `doc` for a comment on a doc, `scenes` (from
 * a video's sidecar) for a time comment on a video. `scopedElsewhere`: the
 * time goes with the request as its anchor, and the server puts the scope
 * line ("At 0:12–0:15 (scene: Features)") at the head itself, so the message
 * doesn't say it twice.
 */
export function commentFixMessage(thread: CommentThread | null, { doc = false, scenes = [], scopedElsewhere = false }: { doc?: boolean; scenes?: VideoScenes; scopedElsewhere?: boolean } = {}) {
  const timed = scopedElsewhere && !!parseTimeAnchor(thread?.selector);
  const lines = [timed ? tr('onScope') : anchorLine(thread?.selector, doc, scenes)];
  const entries = [threadText(thread), ...threadReplies(thread).map((reply) => reply?.text)];
  for (const text of entries) {
    const body = parseCommentText(text || '').body.trim();
    if (body) lines.push(`> ${body.replace(/\n/g, '\n> ')}`);
  }
  const message = lines.join('\n');
  return message.length > MAX_REQUEST_CHARS ? `${message.slice(0, MAX_REQUEST_CHARS - 1)}…` : message;
}
