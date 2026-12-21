import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { ExternalLink, MessageCircle, SendHorizontal, X } from 'lucide-react';
import { ArtifactInlinePreview } from '../cowork/components/artifact/ArtifactInlinePreview';
import { widgetWindow } from '../platform/host';
import { useTranslation } from '../lib/i18n';

/** The card main put in the page's query: the artifact to show and its title. */
export interface WidgetPageCard { title: string; artifact: { path: string; mtime?: number; draftUrl?: string } }

/** The card from `?card=<json>`, or null when it's missing or not one. */
export function cardFromSearch(search: string): WidgetPageCard | null {
  try {
    const raw = new URLSearchParams(search).get('card');
    const card = raw ? (JSON.parse(raw) as Partial<WidgetPageCard>) : null;
    if (!card || typeof card.artifact?.path !== 'string' || !card.artifact.path) return null;
    return { title: typeof card.title === 'string' ? card.title.slice(0, 200) : '', artifact: { path: card.artifact.path, ...(typeof card.artifact.mtime === 'number' ? { mtime: card.artifact.mtime } : {}), ...(typeof card.artifact.draftUrl === 'string' ? { draftUrl: card.artifact.draftUrl } : {}) } };
  } catch {
    return null;
  }
}

/* The frame may grow this tall; main fits the window to the page, up to 80% of the screen, and it scrolls past that. */
const FRAME_MOST = 4000;

/**
 * The HUD panel around a widget (ENG-5836, the owner's "put some love into it"): corner brackets, a header strip to
 * drag the window by (a status dot, the title in small caps, icon buttons: ask, open in Cowork, close), the ask row
 * under it, and the widget. `contentRef` measures what the window should fit.
 */
export function WidgetChrome({ title, children, contentRef }: { title: string; children: ReactNode; contentRef?: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation('computer');
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState('');
  const fieldRef = useRef<HTMLInputElement>(null);
  // The field opened by the person's click: the keys go to it.
  useEffect(() => { if (asking) fieldRef.current?.focus(); }, [asking]);
  const ask = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (!words) return;
    void widgetWindow('ask', { text: words });
    setText('');
    setAsking(false);
  };
  return (
    <main className="aw-panel">
      <span className="aw-corner aw-corner--tl" aria-hidden="true" />
      <span className="aw-corner aw-corner--tr" aria-hidden="true" />
      <span className="aw-corner aw-corner--bl" aria-hidden="true" />
      <span className="aw-corner aw-corner--br" aria-hidden="true" />
      <div ref={contentRef} className="flex min-h-0 flex-1 flex-col">
        <header className="aw-header" data-testid="widget-header">
          <span className="aw-dot" aria-hidden="true" />
          <h1 className="aw-title" title={title}>{title}</h1>
          <span className="aw-actions">
            <button type="button" className="aw-icon" aria-label={t('widgetWindow.ask')} title={t('widgetWindow.ask')} aria-pressed={asking} onClick={() => setAsking((a) => !a)}><MessageCircle aria-hidden="true" /></button>
            <button type="button" className="aw-icon" aria-label={t('widgetWindow.open')} title={t('widgetWindow.open')} onClick={() => { void widgetWindow('open'); }}><ExternalLink aria-hidden="true" /></button>
            <button type="button" className="aw-icon" aria-label={t('widgetWindow.close')} title={t('widgetWindow.close')} onClick={() => { void widgetWindow('close'); }}><X aria-hidden="true" /></button>
          </span>
        </header>
        {asking && (
          <form className="aw-ask" onSubmit={ask}>
            <span className="aw-ask-mark" aria-hidden="true">&gt;</span>
            <input
              ref={fieldRef}
              className="aw-field"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { setText(''); setAsking(false); } }}
              placeholder={t('widgetWindow.askPlaceholder')}
              aria-label={t('widgetWindow.ask')}
            />
            <button type="submit" className="aw-icon" aria-label={t('widgetWindow.askSend')} title={t('widgetWindow.askSend')}><SendHorizontal aria-hidden="true" /></button>
          </form>
        )}
        <div className="aw-body">{children}</div>
      </div>
    </main>
  );
}

/** The widget in its own window: the HUD panel around its live frame. The window's height follows the content's. */
export default function ArtifactWidget({ card }: { card: WidgetPageCard | null }) {
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let last = 0;
    // The panel's natural height: the header, the ask row when open, and the whole widget (not the scroll box it
    // sits in), plus the panel's borders.
    const natural = (c: Element) => (c.classList.contains('aw-body') ? (c.firstElementChild as HTMLElement | null)?.scrollHeight ?? 0 : (c as HTMLElement).offsetHeight);
    const fit = () => {
      const height = Math.ceil([...el.children].reduce((sum, c) => sum + natural(c), 0)) + 2;
      if (height <= 2 || Math.abs(height - last) < 2) return;
      last = height;
      void widgetWindow('fit', { height });
    };
    const watch = new ResizeObserver(fit);
    const observeAll = () => {
      watch.disconnect();
      for (const c of el.children) { watch.observe(c); if (c.firstElementChild) watch.observe(c.firstElementChild); }
      fit();
    };
    // The ask row opening or closing changes what there is to fit.
    const rows = new MutationObserver(observeAll);
    rows.observe(el, { childList: true });
    observeAll();
    return () => { watch.disconnect(); rows.disconnect(); };
  }, [card]);
  if (!card) return null;
  return (
    <WidgetChrome title={card.title} contentRef={contentRef}>
      <ArtifactInlinePreview artifact={{ ...card.artifact, display: 'widget' }} title={card.title} maxHeight={FRAME_MOST} />
    </WidgetChrome>
  );
}
