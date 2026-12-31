// The bar over selected words: inline formatting, a link, "Copy as Markdown",
// "Comment" and "Edit with agent".
// It formats the selection it was raised for (`toolbar.editable`, `toolbar.range`).
import { useLayoutEffect, useState } from 'react';
import { Bold, ClipboardCopy, Code, Italic, Link, MessageSquarePlus, Sparkles, Strikethrough } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { Tooltip } from '../ui';
import FloatPanel from './FloatPanel';
import { applyInlineFormat, focusField, holdRange, wrapSelection } from './caret';
import { shiftShortcut, shortcut } from '../../lib/shortcutLabel';
import { useTranslation } from '../../../lib/i18n';

const FORMATS = [
  { kind: 'bold', keys: () => shortcut('B'), icon: Bold },
  { kind: 'italic', keys: () => shortcut('I'), icon: Italic },
  { kind: 'strike', keys: () => shiftShortcut('X'), icon: Strikethrough },
  { kind: 'code', keys: () => shortcut('E'), icon: Code },
];

export default function FloatingToolbar({ toolbar, canFormat, canAsk, onLinkMode, onClose, onAsk, onComment, onCopy }) {
  const { t } = useTranslation('docs');
  const { t: tArtifacts } = useTranslation('artifacts');
  const [href, setHref] = useState('');
  const { editable: el, range, mode } = toolbar;
  // The words stay marked for the link, whatever others write around them.
  useLayoutEffect(() => (mode === 'link' && range ? holdRange(range) : undefined), [mode, range]);
  if (!canFormat && !canAsk && !onComment && !onCopy) return null;
  const link = (value) => {
    if (el && range) {
      // The link box has the focus now: give the words their selection back first.
      const url = /^(https?:|mailto:)/i.test(value) ? value : `https://${value}`;
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      if (wrapSelection(el, 'a', { href: url })) el.dispatchEvent(new Event('input', { bubbles: true }));
      focusField(el);
    }
    onClose();
  };
  const place = { rect: toolbar.rect, side: 'above', align: 'center', gap: 8, className: 'doc-float' };
  if (mode === 'link') {
    return (
      <FloatPanel {...place} role="dialog" aria-label={t('format.addLink')}>
        <input className="doc-float__input" autoFocus aria-label={t('format.linkAddress')} placeholder={t('format.linkPlaceholder')} value={href}
          onChange={(e) => setHref(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (href.trim()) link(href.trim()); } if (e.key === 'Escape') onClose(); }} />
      </FloatPanel>
    );
  }
  return (
    <FloatPanel {...place} role="toolbar" aria-label={t('format.label')} onMouseDown={(e) => e.preventDefault()}>
      {canFormat && (
        <>
          {FORMATS.map((f) => {
            const name = t(`format.${f.kind}`);
            return (
              <Tooltip key={f.kind} content={`${name} ${f.keys()}`} side="top">
                <button type="button" className="doc-float__btn" aria-label={name} onClick={() => applyInlineFormat(f.kind, el)}>
                  <Icon of={f.icon} size={14} />
                </button>
              </Tooltip>
            );
          })}
          <Tooltip content={`${t('format.link')} ${shortcut('K')}`} side="top">
            <button type="button" className="doc-float__btn" aria-label={t('format.link')} onClick={onLinkMode}><Icon of={Link} size={14} /></button>
          </Tooltip>
        </>
      )}
      {canFormat && (onCopy || onComment || canAsk) && <span className="doc-float__sep" />}
      {onCopy && (
        <Tooltip content={t('export.copyMarkdown')} side="top">
          <button type="button" className="doc-float__btn" aria-label={t('export.copyMarkdown')} onClick={onCopy}>
            <Icon of={ClipboardCopy} size={14} />
          </button>
        </Tooltip>
      )}
      {onComment && (
        <button type="button" className="doc-float__btn" onClick={onComment}>
          <Icon of={MessageSquarePlus} size={14} /> {tArtifacts('comments.toolbar.commentLabel')}
        </button>
      )}
      {canAsk && (
        <button type="button" className="doc-float__btn doc-float__btn--agent" onClick={onAsk}>
          <Icon of={Sparkles} size={14} /> {t('ask.label')}
        </button>
      )}
    </FloatPanel>
  );
}
