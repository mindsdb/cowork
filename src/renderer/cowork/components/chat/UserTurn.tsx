import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { MarkdownContent, MarkdownPlainText } from '../markdown/MarkdownContent';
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
 * `verbatim` shows the message as the plain text it is, in the same type.
 * Styles live in globals.css (`.user-turn*`).
 */
export function UserTurn({
  content,
  children,
  verbatim = false,
  footer,
  attachments,
  actions,
  deleting = false,
  className = '',
  turnId,
}: {
  content: string;
  children?: ReactNode;
  /** Show `content` as written, its spaces and line breaks kept, never read
   *  as Markdown or HTML: text that never went through the composer, such
   *  as a prompt typed into a hosted agent's terminal (Factory's Chat). */
  verbatim?: boolean;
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
  const contentRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(true);
  const [overflowing, setOverflowing] = useState(false);
  const custom = children != null;
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return undefined;
    // scrollHeight reports full content height even while max-height clamps
    // the box, so overflow is measurable without expanding first. Re-runs on
    // width changes (sidebar toggle, window resize) via the ResizeObserver.
    const measure = () => setOverflowing(el.scrollHeight > USER_CLAMP_MAX_PX + 8);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [content, custom]);
  const clamped = collapsed && overflowing;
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
            <div
              ref={contentRef}
              className={clamped ? 'user-turn-clamp user-turn-clamp--faded' : undefined}
              style={clamped ? { maxHeight: USER_CLAMP_MAX_PX } : undefined}
            >
              {/* Verbatim text keeps every character, `<draft>` included,
                  in the markdown body's type and with its clamp. Otherwise
                  the same markdown pipeline as answers, so fences, emphasis and
                  lists typed in the composer render. Forms and charts are off:
                  a special fence typed by the user must not trigger renderers
                  reserved for assistant output. Single newlines stay line
                  breaks: the reader typed them with Shift+Enter or pasted
                  them, and CommonMark would join the lines into one. */}
              {verbatim
                ? <MarkdownPlainText>{content}</MarkdownPlainText>
                : <MarkdownContent text={content} variant="user" softBreaks enableForms={false} enableCharts={false} />}
            </div>
          )}
          {!custom && overflowing && (
            <button
              type="button"
              className="user-turn-more"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((c) => !c)}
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
