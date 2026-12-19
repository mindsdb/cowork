import { useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import {
  Bold, Code, Heading, Italic, Link, List, ListOrdered, ListTodo, TextQuote, type LucideProps,
} from 'lucide-react';
import type { ComponentType } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';
import Button from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Tooltip } from '../ui/Tooltip';
import { FORMAT_KEYS, MARKDOWN_FORMATS, type MarkdownFormat } from './markdownCommands';

/* A button's key in its hint, as plain muted text 8 px after the name, the
   way Cowork's side bar writes its shortcuts rather than in a key chip. */
const KEY_HINT_STYLE: CSSProperties = {
  marginLeft: 8,
  font: '500 11px var(--font-mono)',
  color: 'color-mix(in srgb, var(--surface) 65%, var(--ink))',
};

/* The Markdown editor's format toolbar: nine icon buttons above the source,
   inside the editor's border. It is one Tab stop named "Format": the arrow
   keys, Home and End move between its buttons. A press on a button keeps
   the focus and the selection in the editor's text, so the words stay
   selected and typing goes on there. Each button's tooltip shows its name,
   and its keys for the four that have them, as the doc editor's toolbar
   does. */

const ICONS: Readonly<Record<MarkdownFormat, ComponentType<LucideProps>>> = {
  heading: Heading,
  bold: Bold,
  italic: Italic,
  quote: TextQuote,
  code: Code,
  link: Link,
  bulletedList: List,
  numberedList: ListOrdered,
  taskList: ListTodo,
};

export interface MarkdownToolbarProps {
  /* Runs the format on the editor's selection and gives the editor the focus back. */
  onFormat: (format: MarkdownFormat) => void;
}

export default function MarkdownToolbar({ onFormat }: MarkdownToolbarProps) {
  const { t } = useTranslation('docs');
  const [active, setActive] = useState(0);
  const buttons = useRef<(HTMLElement | null)[]>([]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = MARKDOWN_FORMATS.length - 1;
    const next = { ArrowRight: active + 1, ArrowLeft: active - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const index = (next + MARKDOWN_FORMATS.length) % MARKDOWN_FORMATS.length;
    setActive(index);
    buttons.current[index]?.focus();
  };
  /* A press on a button or between them would move the focus away from
     the selection. */
  const keepFocus = (event: MouseEvent) => event.preventDefault();

  /* tabIndex -1 lets script focus the toolbar without a Tab stop of its
     own: its one Tab stop is the active button. */
  return (
    <div className="cm-markdown-toolbar" role="toolbar" aria-label={t('format.label')} aria-orientation="horizontal"
      tabIndex={-1} onKeyDown={move} onMouseDown={keepFocus}>
      {MARKDOWN_FORMATS.map((format, index) => {
        const name = t(`format.${format}`);
        const key = FORMAT_KEYS[format]?.toUpperCase();
        return (
          <Tooltip key={format} content={key ? <>{name}<kbd style={KEY_HINT_STYLE}>{shortcut(key)}</kbd></> : name}>
            <Button ref={element => { buttons.current[index] = element; }} variant="subtle" size="sm" icon
              aria-label={name} aria-keyshortcuts={key ? `${usesMacShortcuts() ? 'Meta' : 'Control'}+${key}` : undefined}
              tabIndex={index === active ? 0 : -1}
              onFocus={() => setActive(index)} onClick={() => onFormat(format)}>
              <Icon of={ICONS[format]} size={14} />
            </Button>
          </Tooltip>
        );
      })}
    </div>
  );
}
