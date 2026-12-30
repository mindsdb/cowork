import type { ReactNode } from 'react';

import { MarkdownContent } from '../markdown/MarkdownContent';
import { useClamp } from '../../hooks/useClamp';
import { trimCopiedSelection } from '../../lib/clipboard';
import { useTranslation } from '../../../lib/i18n';

// Long user messages clamp to ~8 lines behind a "Show more" toggle so a big
// pasted prompt doesn't dominate the viewport before the answer starts.
export const USER_CLAMP_MAX_PX = 176;

/**
 * The user's side of a chat turn, shared by Cowork chat and Code Mode: a
 * right-aligned bubble rendering the message as markdown, clamped when long,
 * with optional attachments and an action row (TurnActions) beneath it.
 *
 * `children` replaces the message body for turns that render as a card
 * instead of text (such as an artifact repair handoff); those are not clamped.
 * Styles live in globals.css (`.user-turn*`).
 */
export function UserTurn({
  content,
  children,
  footer,
  attachments,
  actions,
  deleting = false,
  className = '',
  turnId,
}: {
  content: string;
  children?: ReactNode;
  /** Inside the bubble, under the message: a chip such as the artifact a
   *  message from the viewer's chat bar was about (ENG-4227). */
  footer?: ReactNode;
  attachments?: ReactNode;
  actions?: ReactNode;
  deleting?: boolean;
  className?: string;
  turnId?: string;
}) {
  const { t } = useTranslation('chat');
  const custom = children != null;
  const { ref, clampProps, collapsed, overflowing, toggle } = useClamp(custom ? null : USER_CLAMP_MAX_PX, content);
  return (
    <div
      className={`user-turn${deleting ? ' opacity-60 [transition:opacity_var(--dur-hover)_ease]' : ''} ${className}`}
      aria-busy={deleting || undefined}
      data-turn-id={turnId}
      onCopy={trimCopiedSelection}
    >
      <div className="user-turn-inner">
        <div className="user-turn-bubble">
          {custom ? children : (
            <div ref={ref} {...clampProps}>
              {/* The same markdown pipeline as answers, so fences, emphasis and
                  lists typed in the composer render. Forms and charts are off:
                  a special fence typed by the user must not trigger renderers
                  reserved for assistant output. Single newlines stay line
                  breaks: the reader typed them with Shift+Enter or pasted
                  them, and CommonMark would join the lines into one. */}
              <MarkdownContent text={content} variant="user" softBreaks enableForms={false} enableCharts={false} />
            </div>
          )}
          {!custom && overflowing && (
            <button
              type="button"
              className="text-clamp-more"
              aria-expanded={!collapsed}
              onClick={toggle}
            >
              {collapsed ? t('userTurn.showMore') : t('userTurn.showLess')}
            </button>
          )}
          {footer}
        </div>
        {attachments}
        {actions}
      </div>
    </div>
  );
}
