// One comment thread card, matching the published viewer (Figma 515-2287).
// A SUMMARY of the thread, not the conversation: avatar + name + relative
// time (+ edited), the text clamped to 4 lines, and a footer with the reply
// count and its location context. The full thread (replies, editing) lives
// in the on-artifact popover, reached by clicking the card or pressing Enter
// or Space on its text (onFocus); with no popover (a doc), the card opens to
// hold the replies itself (`onReply`).
//
// Hover highlights the anchored element in the iframe (onHover/onLeave).
// Owner actions remain visible so they are usable from touch and keyboard.

import { useEffect, useRef, useState } from 'react';
import Ico from '../../Icons';
import { composeCommentText, parseCommentText } from '../../../lib/commentImages';
import { CommentImages } from './CommentImages';
import { replyAuthorEmail, threadAuthorEmail, threadReplies, threadText, viewerCanEdit, isoToEpoch }
  from '../../../lib/commentsReducer';
import { UnanchoredComposer } from './UnanchoredComposer';
import { Tooltip } from '../../ui';
import OverflowMenu from '../../OverflowMenu';
import { CheckCircleIcon, DotsIcon, InfoIcon } from './icons';
import i18n, { useTranslation } from '../../../../lib/i18n';

const tr = (key, vars) => i18n.t(key, { ns: 'artifacts', ...vars });

// ── Reference-exact presentation helpers ───────────────────────────────────

function displayName(email) {
  const s = String(email || '');
  const i = s.indexOf('@');
  return i > 0 ? s.slice(0, i) : s || tr('comments.card.anonymous');
}
function initials(email) {
  const parts = displayName(email).split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[1][0] : '')).toUpperCase();
}
const AVATAR_COLORS = ['#D99A1C', '#1A8596', '#5F8AD9', '#C46FB0', '#5FB87A', '#D97A5F', '#8F7FD9'];
function avatarColor(email) {
  const a = String(email || '');
  let h = 0;
  for (let i = 0; i < a.length; i += 1) h = (h * 31 + a.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

/** 16px initials avatar, color hashed from the email (matches the layer's). */
function Avatar({ email }) {
  return (
    <span
      className="w-[16px] h-[16px] rounded-full shrink-0 flex items-center justify-center
        text-white text-[8px] font-semibold"
      style={{ background: avatarColor(email), boxShadow: '0 0 0 0.5px rgba(39,39,42,0.1)' }}
    >
      {initials(email)}
    </span>
  );
}

/** Relative time with the panel's timestamp format ("3 days ago"). */
function commentTimeAgo(epochSeconds) {
  const ts = isoToEpoch(epochSeconds);
  if (!ts) return '';
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 45) return tr('comments.card.justNow');
  if (diff < 3600) return tr('comments.card.minutesAgo', { count: Math.round(diff / 60) });
  if (diff < 86400) return tr('comments.card.hoursAgo', { count: Math.round(diff / 3600) });
  if (diff < 2592000) return tr('comments.card.daysAgo', { count: Math.round(diff / 86400) });
  try { return new Date(ts * 1000).toLocaleDateString(); } catch { return ''; }
}


// Editing your own comment in its card (ENG-4383): the words only, in a box
// that grows with them. Enter or focus leaving saves, Shift+Enter breaks the
// line, Escape cancels. Clicks inside don't reach the card (which would go to
// the comment on the page).
function InlineCommentEdit({ words, onSave, onCancel }) {
  const { t } = useTranslation('artifacts');
  const [value, setValue] = useState(words);
  const ref = useRef(null);
  const doneRef = useRef(false);
  const finish = (save) => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (save) onSave(value.trim());
    else onCancel();
  };
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, []);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(160, node.scrollHeight)}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="artifact-inline-comment-edit"
      aria-label={t('comments.card.editAriaLabel')}
      value={value}
      rows={1}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
        else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
          event.preventDefault();
          finish(true);
        }
      }}
    />
  );
}

/** Avatar · name · relative time (+ `children`, e.g. "edited"): a card's head and each reply's. */
function AuthorLine({ email, at, children }) {
  return (
    <>
      <span className="flex items-center gap-1 min-w-0">
        <Avatar email={email} />
        <span className="text-base font-medium leading-[20px] text-ink truncate">
          {displayName(email)}
        </span>
      </span>
      <span className="text-base leading-[20px] text-ink-3 whitespace-nowrap">
        {commentTimeAgo(at)}
        {children}
      </span>
    </>
  );
}

// A thread held in its card: the replies in order, then a box to add one.
// Clicks inside stay here rather than going to the card.
function ThreadReplies({ thread, loadImage, onReply, canComment = true }) {
  const { t } = useTranslation('artifacts');
  return (
    <div role="presentation" className="flex flex-col gap-2 pl-3 border-l border-line" onClick={(event) => event.stopPropagation()}>
      {threadReplies(thread).map((reply, index) => {
        const { body, images } = parseCommentText(reply?.text || '');
        const email = replyAuthorEmail(reply);
        return (
          <div key={reply?.id || index} className="flex flex-col gap-1">
            <div className="flex items-center gap-[6px] min-w-0">
              <AuthorLine email={email} at={reply?.created_at} />
            </div>
            <div className="text-base leading-[20px] text-ink whitespace-pre-wrap break-words">{body}</div>
            <CommentImages images={images} loadImage={loadImage} />
          </div>
        );
      })}
      {canComment && (
        <UnanchoredComposer
          placeholder={t('comments.card.replyPlaceholder')}
          ariaLabel={t('comments.card.replyAriaLabel')}
          onCreate={({ text, images }) => onReply(thread.id, text, images)}
        />
      )}
    </div>
  );
}

export function CommentThreadCard({
  thread,
  state,      // layer anchor state: 'hidden' | 'orphan' | undefined
  viewer,
  // False for a viewer (ENG-5283): the card reads, with no reply, edit or
  // delete, even on a comment of their own.
  canComment = true,
  canResolve = false,
  canAddressWithAgent = false,
  // A repair request in flight anywhere on this artifact, and whether this
  // thread is the one an agent is currently working on.
  agentBusy = false,
  agentWorking = false,
  // Waiting its turn in the "Ask for a change" bar's queue.
  agentQueued = false,
  onStatus,
  onAddressWithAgent,
  onRequestDelete, // ({ threadId }) → panel confirms + dispatches
  onHover,
  onLeave,
  onFocus,
  // Reads a comment image by id (CommentImages); absent: images aren't shown.
  loadImage = null,
  // `(threadId, text) => Promise<boolean>`: saves an edit of your own comment
  // made right here (ENG-4383); absent, the card offers none.
  onEditThread = null,
  // `(threadId, text, images) => Promise<boolean>`: where there is no
  // on-artifact popover (a doc), the card holds the thread itself: while
  // `expanded`, its replies and a box to reply.
  onReply = null,
  expanded = false,
}) {
  // The text's image markers become thumbnails under the words (ENG-4410).
  const { body, images } = parseCommentText(threadText(thread));
  const { t } = useTranslation('artifacts');
  const resolved = thread.status === 'resolved';
  const done = resolved || thread.status === 'dismissed';
  // The injected layer detects selectors that no longer resolve after edits.
  // Hidden selectors still resolve but point to another slide or tab.
  const hidden = state === 'hidden';
  const unanchored = !thread.selector || state === 'orphan';
  // No selector at all = an INTENTIONAL general comment (composer path);
  // a selector that stopped resolving = version drift — different tooltips.
  const general = !thread.selector;
  const mine = canComment && viewerCanEdit(thread.payload, viewer);
  // Pinned to a part of the artifact that is on the page: clicking the card
  // goes there (the layer's focus reveals it first).
  const pinned = !!thread.selector && !unanchored && !hidden;
  const [editing, setEditing] = useState(false);
  const nReplies = threadReplies(thread).length;
  const repliesTxt = nReplies ? t('comments.card.replies', { count: nReplies }) : '';
  const email = threadAuthorEmail(thread);
  // Holding its thread: the whole text, the replies and a box to reply.
  const holdsThread = expanded && !!onReply;

  return (
    <div
      role="presentation"
      className={[
        'group relative flex flex-col gap-2 p-2 rounded-card-row cursor-pointer shrink-0',
        'transition-colors hover:bg-surface-2 [&:has([data-popup-open])]:bg-surface-2',
        done ? 'opacity-55' : '',
      ].join(' ')}
      onMouseEnter={() => !unanchored && !hidden && onHover?.(thread.id)}
      onMouseLeave={() => !unanchored && !hidden && onLeave?.(thread.id)}
      onClick={() => onFocus?.(thread.id)}
    >
      {/* Head: avatar · name · time (+edited) */}
      <div className="flex items-center gap-[6px] min-w-0">
        <AuthorLine email={email} at={thread.created_at || thread.updated_at}>
          {thread.payload?.edited_at && (
            <span className="text-xs text-ink-4"> {t('comments.card.edited')}</span>
          )}
        </AuthorLine>
        {mine && onEditThread && !editing && (
          <Tooltip content={t('comments.card.edit')}>
            <button
              type="button"
              className="mini-icon-btn ml-auto shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
              aria-label={t('comments.card.edit')}
              onClick={(event) => { event.stopPropagation(); setEditing(true); }}
            >
              {Ico.edit(12)}
            </button>
          </Tooltip>
        )}
      </div>

      {/* Text — clamped to 4 lines; the full text lives in the thread popover.
          Your own comment edits right here: Enter or clicking away saves,
          Escape cancels, and its images stay as they are. */}
      {editing ? (
        <InlineCommentEdit
          words={body}
          onCancel={() => setEditing(false)}
          onSave={async (words) => {
            setEditing(false);
            if (words === body.trim() || (!words && !images.length)) return;
            await onEditThread(thread.id, composeCommentText(words, images));
          }}
        />
      ) : (
        /* The text is the card's keyboard way to its thread; a click anywhere
           on the card goes there too. */
        <div role="button" tabIndex={0}
          className={`text-base leading-[20px] text-ink whitespace-pre-wrap break-words${holdsThread ? '' : ' line-clamp-4'}`}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            onFocus?.(thread.id);
          }}>
          {body}
        </div>
      )}
      <CommentImages images={images} loadImage={loadImage} />

      {holdsThread && (
        <ThreadReplies thread={thread} loadImage={loadImage} onReply={onReply} canComment={canComment} />
      )}

      {/* Foot: reply count and plain-language location context. */}
      {(repliesTxt || unanchored || hidden || pinned) && (
        <div className="flex items-center justify-between min-h-[16px]">
          <span className="text-[12px] leading-[16px] text-ink-4">{repliesTxt}</span>
          {hidden ? (
            <Tooltip content={t('comments.card.hiddenTip')}>
              <span className="inline-flex items-center gap-1 px-[2px] rounded-[4px]
                bg-surface-2 text-ink-3 text-[12px] leading-[16px] cursor-default">
                <InfoIcon />
                <span>{t('comments.card.notVisible')}</span>
              </span>
            </Tooltip>
          ) : unanchored ? (
            <Tooltip content={general ? t('comments.card.generalTip') : t('comments.card.unattachedTip')}>
              <span className="inline-flex items-center gap-1 px-[2px] rounded-[4px]
                bg-surface-2 text-ink-3 text-[12px] leading-[16px] cursor-default">
                <InfoIcon />
                <span>{general ? t('comments.card.general') : t('comments.card.notAttached')}</span>
              </span>
            </Tooltip>
          ) : pinned ? (
            <Tooltip content={t('comments.card.pinnedTip')}>
              <span className="inline-flex items-center gap-1 px-[2px] rounded-[4px]
                bg-surface-2 text-ink-3 text-[12px] leading-[16px] cursor-default">
                {Ico.pin(12)}
                <span>{t('comments.card.pinned')}</span>
              </span>
            </Tooltip>
          ) : null}
        </div>
      )}

      {/* Owner decisions stay visible: they must be easy to find, and
          must remain reachable without hover on touch and keyboard.

          Deleting your own comment is not an owner decision — the comments
          service authorizes it by authorship (403 "not author") — so `mine`
          keeps the cluster alive on its own. Gating the whole thing on
          `canResolve` also took Delete away from the owner whenever the service
          answers without `capabilities` at all (an inference deployment
          predating #465), and the client has no business being stricter. */}
      {(canResolve || mine) && <div
        role="presentation"
        className="artifact-comment-actions"
        onClick={(event) => event.stopPropagation()}
      >
        {!done && canAddressWithAgent && onAddressWithAgent && (
          <button
            type="button"
            className="artifact-comment-agent-action"
            disabled={agentBusy || agentWorking || agentQueued}
            aria-busy={agentBusy || agentWorking}
            onClick={() => onAddressWithAgent(thread)}
          >
            {Ico.sparkle(14)}
            {agentWorking
              ? t('comments.card.agentWorking')
              : agentQueued
                ? t('comments.card.agentQueued')
                : agentBusy ? t('comments.card.starting') : t('comments.card.addressWithAgent')}
          </button>
        )}
        {canResolve && (
          <Tooltip content={resolved ? t('comments.card.reopenComment') : t('comments.card.resolveComment')}>
            <button
              type="button"
              aria-label={resolved ? t('comments.card.reopen') : t('comments.card.markResolved')}
              className="artifact-comment-secondary-action"
              onClick={() => onStatus?.(thread.id, resolved ? 'open' : 'resolved')}
            >
              <CheckCircleIcon /> <span>{resolved ? t('comments.card.reopen') : t('comments.card.resolve')}</span>
            </button>
          </Tooltip>
        )}
        {mine && (
          <OverflowMenu
            label={t('comments.card.more')}
            width={145}
            icon={<DotsIcon />}
            size="md"
            items={[{
              label: t('common.delete'),
              icon: Ico.trash(14),
              danger: true,
              onClick: () => onRequestDelete?.({ threadId: thread.id }),
            }]}
          />
        )}
      </div>}
    </div>
  );
}

export default CommentThreadCard;
