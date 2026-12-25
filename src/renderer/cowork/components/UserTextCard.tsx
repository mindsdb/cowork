// The text a scratchpad cell showed the user with print_to_user(): a directory
// tree, a log, a long table. The agent refers to it instead of repeating it,
// so the card stays as it is once the turn is done.
import { useMemo } from 'react';
import { useTranslation } from '../../lib/i18n';
import { useClamp } from '../hooks/useClamp';
import { parseUserText } from '../lib/userText';
import { CopyButton } from './CopyButton';
import { MarkdownContent } from './markdown/MarkdownContent';

const FOLDED_MAX_PX = 360;

export function UserTextCard({ message, id, conversationId }: { message: string; id: string; conversationId: string }) {
  const { t } = useTranslation('chat');
  const { note, text, verbatim } = useMemo(() => parseUserText(message), [message]);
  const { ref, clampProps, collapsed, overflowing, toggle } = useClamp(FOLDED_MAX_PX, text);
  return (
    <div
      data-testid="user-text-card"
      className="w-full overflow-hidden rounded-xl border border-[var(--line)] bg-[color-mix(in_srgb,var(--ink)_2.5%,var(--surface))]"
    >
      <div className="flex items-center gap-2 border-b border-[var(--line)] py-1.5 pl-3.5 pr-2 text-13">
        <span className="flex-none font-medium text-ink">{t('scratchpad.output')}</span>
        <span className="min-w-0 flex-1 truncate text-ink-3">{note}</span>
        <CopyButton text={text} label={`${t('figure.copy')}: ${t('scratchpad.output')}`} />
      </div>
      <div className="px-3.5 py-2.5">
        {/* Long lines scroll here, outside the fold, which would hide the scrollbar. */}
        <div className="overflow-x-auto">
          <div className={verbatim ? 'w-max min-w-full' : undefined}>
            <div ref={ref} {...clampProps}>
              {verbatim ? (
                <pre className="m-0 whitespace-pre font-mono text-12 text-ink">{text}</pre>
              ) : (
                // It can hold data the model never read, so nothing in it asks for
                // input or runs, and it gets none of the fixes meant for replies.
                <MarkdownContent
                  text={text}
                  id={id}
                  complete
                  conversationId={conversationId}
                  enableForms={false}
                  enableCharts={false}
                  neutralizeLoopback
                />
              )}
            </div>
          </div>
        </div>
        {overflowing && (
          <button type="button" className="text-clamp-more mt-2" aria-expanded={!collapsed} onClick={toggle}>
            {collapsed ? t('userTurn.showMore') : t('userTurn.showLess')}
          </button>
        )}
      </div>
    </div>
  );
}
