// Text a person wrote for the agent, to read and take away: a scheduled
// task's prompt, a skill's instructions. A heading over a box holding the text
// as markdown, selectable, with Copy at the box's foot.
//
//   <PromptBlock title={t('skillDetail.instructions')} text={skill.declarative} />
//   <PromptBlock title={…} text={task.prompt} softBreaks collapsible />
//
// `collapsible` cuts long text behind Show more, for a page that has more
// under it. Copy always takes the whole text, as written. `softBreaks` keeps
// single newlines, for text typed into a box rather than a markdown file.
// `reader` draws the text in the Library's reader, as a skill's instructions
// need: sanitized, with no charts or forms, and Mermaid in a sandboxed frame.
// `id` names the text for the markdown renderer.
// `empty` stands in when there is no text.

import type { ReactNode } from 'react';
import { ListGroup, ListNotice } from './collection';
import { CopyButton } from './CopyButton';
import { MarkdownContent } from './markdown/MarkdownContent';
import { useClamp } from '../hooks/useClamp';
import { trimCopiedSelection } from '../lib/clipboard';
import { useTranslation } from '../../lib/i18n';

// About four lines.
const COLLAPSED_MAX_PX = 92;

export interface PromptBlockProps {
  title: string;
  text?: string | null;
  collapsible?: boolean;
  softBreaks?: boolean;
  reader?: boolean;
  id?: string;
  empty?: ReactNode;
}

export function PromptBlock({ title, text, collapsible = false, softBreaks = false, reader = false, id, empty = null }: PromptBlockProps) {
  const { t } = useTranslation('chat');
  const { ref, clampProps, collapsed, overflowing, toggle } = useClamp(collapsible ? COLLAPSED_MAX_PX : null, text);
  const heading = <h2>{title}</h2>;
  if (!text?.trim()) {
    return empty && <ListGroup title={heading}><ListNotice className="p-4">{empty}</ListNotice></ListGroup>;
  }
  return (
    <ListGroup title={heading}>
      <ListNotice className="px-4 pt-4 pb-2">
        <div className="max-w-[760px] select-text [&_.markdown-content>:first-child]:mt-0 [&_.markdown-content>:last-child]:mb-0" onCopy={trimCopiedSelection} data-testid="prompt-text">
          <div ref={ref} {...clampProps}>
            {/* Forms and charts are for the assistant's own output. */}
            <MarkdownContent text={text} id={id} complete reader={reader} softBreaks={softBreaks} enableForms={false} enableCharts={false} />
          </div>
        </div>
        <div className="mt-1 flex min-h-7 items-center justify-between">
          {overflowing ? (
            <button type="button" className="text-clamp-more" aria-expanded={!collapsed} onClick={toggle}>
              {collapsed ? t('userTurn.showMore') : t('userTurn.showLess')}
            </button>
          ) : <span />}
          <span className="-mr-2 inline-flex"><CopyButton className="!text-13" text={text} label={`${t('figure.copy')}: ${title}`} /></span>
        </div>
      </ListNotice>
    </ListGroup>
  );
}

export default PromptBlock;
