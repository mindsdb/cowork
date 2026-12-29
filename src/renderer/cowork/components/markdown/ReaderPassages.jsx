import { createContext, createElement, useContext, useEffect, useState } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { copyText } from '../../lib/clipboard';
import Ico from '../Icons';
import { libraryMarkdownAddress } from './libraryAddresses';

const buttonClass = 'inline-flex h-6 min-w-6 items-center justify-center rounded px-1 text-ink-3 '
  + 'hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent';

/* The editor supplies the offset from a rendered block's first source
   line to its real line in the file and resolves ids across the whole file. */
export const PassageDocument = createContext(null);

export function PassageControl({ pageId, line, heading, label, resolve, compact }) {
  const { t } = useTranslation('factory');
  const headingAction = heading && t('reader.copyHeadingAddress', {
    heading: label || t('reader.untitledHeading'), line,
  });
  const [feedback, setFeedback] = useState(null);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(null), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    const passage = resolve?.(line);
    const fragment = (resolve ? passage?.heading : heading) || 'L' + line;
    const ok = await copyText(libraryMarkdownAddress(pageId, passage?.label || label || fragment, fragment));
    setFeedback({ ok });
  }

  const status = feedback && <span role="status" className="absolute end-0 top-full z-10 whitespace-nowrap rounded bg-surface-2 px-2 py-1 text-ink shadow">
    {feedback.ok ? t('markdown.copied', { ns: 'chat' }) : t('reader.copyFailed')}
  </span>;

  const action = headingAction || t('reader.copyLineAddress', { line });
  /* The editor's 28px gutter fits up to L99. Longer numbers keep the
     full address in their accessible name and tooltip. */
  const lineLabel = compact ? (line >= 100 ? Ico.link(12) : null) : 'L' + line;
  return <span data-passage-controls="" data-feedback={feedback ? '' : undefined}
    className="relative inline-flex select-none items-center font-mono text-xs font-normal not-italic">
    <button type="button" className={heading ? undefined : buttonClass} tabIndex={resolve ? -1 : undefined}
      data-copy-heading={heading ? (resolve ? '' : heading) : undefined}
      data-copy-line={heading ? undefined : line} title={action} aria-label={action}
      onMouseDown={resolve ? event => event.preventDefault() : undefined} onClick={copy}>
      {heading ? <>{Ico.link(12)}{!compact && <span>{t('reader.copyAddress')}</span>}</> : lineLabel}
    </button>
    {status}
  </span>;
}

function Passage({ pageId, line, heading, node, children }) {
  const owner = useContext(PassageDocument);
  const label = heading ? node.properties.dataHeadingLabel : node.data.passageLabel;
  const layout = heading ? 'library-passage-heading' : 'library-passage-line grid min-w-0 grid-cols-[minmax(0,1fr)_0] items-baseline';
  return <div className={'library-passage ' + layout}>
    {children}
    <PassageControl pageId={pageId} line={Number(line) + (owner?.offset ?? 0)}
      heading={heading} label={label} resolve={owner?.resolve} compact={!!owner && !heading} />
  </div>;
}

// Keep the original data-line element (including the code card and display
// math wrapper) as the scroll target. A list can only contain li elements, so
// its buttons go inside the item. Headings and tables keep the controls outside.
export function passageComponents(components, pageId, lineTags) {
  if (!pageId) return components;
  const result = { ...components };
  for (const tag of [...lineTags, 'div']) {
    const Component = components[tag];
    result[tag] = function ReaderBlock({ node, ...props }) {
      const render = (attributes) => Component
        ? <Component {...attributes} node={node} />
        : createElement(tag, attributes);
      const line = props['data-line'];
      if (!line) return render(props);
      // A footnote's list item also has an id, used by Markdown's back link.
      const heading = props['data-heading-label'] === undefined ? undefined : props.id;
      const passage = (children) => <Passage pageId={pageId} line={line} heading={heading} node={node}>{children}</Passage>;
      if (tag === 'li') return render({ ...props, children: passage(<div>{props.children}</div>) });
      return passage(render(props));
    };
  }
  return result;
}
