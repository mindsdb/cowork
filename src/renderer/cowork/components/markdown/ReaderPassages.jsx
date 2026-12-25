import { createElement, useEffect, useState } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { copyText } from '../../lib/clipboard';
import Ico from '../Icons';
import { libraryMarkdownAddress } from './libraryAddresses';

const buttonClass = 'inline-flex h-6 min-w-6 items-center justify-center rounded px-1 text-ink-3 '
  + 'hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent';

function Passage({ pageId, line, heading, node, children }) {
  const { t } = useTranslation('factory');
  const label = heading ? node.properties.dataHeadingLabel : node.data.passageLabel;
  const headingAction = heading && t('reader.copyHeadingAddress', {
    heading: label || t('reader.untitledHeading'), line,
  });
  const [feedback, setFeedback] = useState(null);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(null), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);

  async function copy(fragment) {
    const ok = await copyText(libraryMarkdownAddress(pageId, label || fragment, fragment));
    setFeedback({ ok });
  }

  const status = feedback && <span role="status" className="absolute end-0 top-full z-10 whitespace-nowrap rounded bg-surface-2 px-2 py-1 text-ink shadow">
    {feedback.ok ? t('markdown.copied', { ns: 'chat' }) : t('reader.copyFailed')}
  </span>;

  /* A heading offers its address as a chip right after its text; every other
     block offers its line address as an "L" label in the gutter at its right. */
  if (heading) {
    return <div className="library-passage library-passage-heading">
      {children}
      <span data-passage-controls="" data-feedback={feedback ? '' : undefined} className="relative inline-flex select-none items-center">
        <button type="button" data-copy-heading={heading}
          title={headingAction} aria-label={headingAction} onClick={() => copy(heading)}>
          {Ico.link(12)}<span>{t('reader.copyAddress')}</span>
        </button>
        {status}
      </span>
    </div>;
  }
  return <div className="library-passage library-passage-line grid min-w-0 grid-cols-[minmax(0,1fr)_0] items-baseline">
    {children}
    <span data-passage-controls="" data-feedback={feedback ? '' : undefined} className="relative inline-flex select-none items-center font-mono text-xs font-normal not-italic">
      <button type="button" data-copy-line={line} className={buttonClass}
        title={t('reader.copyLineAddress', { line })} aria-label={t('reader.copyLineAddress', { line })}
        onClick={() => copy('L' + line)}>L{line}</button>
      {status}
    </span>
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
