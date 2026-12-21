import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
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
 * The widget in its own window (ENG-5836, the owner's feedback): a header to drag it by, close it, open its task in
 * Cowork, or ask about it (to the call when one is up, else its task); under it the live frame. The window's height
 * follows the content's.
 */
export default function ArtifactWidget({ card }: { card: WidgetPageCard | null }) {
  const { t } = useTranslation('computer');
  const contentRef = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState('');
  const fieldRef = useRef<HTMLInputElement>(null);
  // The field opened by the person's click: the keys go to it.
  useEffect(() => { if (asking) fieldRef.current?.focus(); }, [asking]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let last = 0;
    const fit = () => {
      const height = Math.ceil(el.scrollHeight);
      if (!height || Math.abs(height - last) < 2) return;
      last = height;
      void widgetWindow('fit', { height });
    };
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    fit();
    return () => watch.disconnect();
  }, [card]);

  if (!card) return null;
  const ask = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (!words) return;
    void widgetWindow('ask', { text: words });
    setText('');
    setAsking(false);
  };
  return (
    <main className="h-screen w-screen overflow-auto" style={{ background: 'var(--bg)' }}>
      <div ref={contentRef}>
        <header
          className="flex items-center gap-2 px-2 py-1 text-xs"
          style={{ WebkitAppRegion: 'drag', borderBottom: '1px solid var(--border)' } as CSSProperties}
          data-testid="widget-header"
        >
          <span className="min-w-0 flex-1 truncate font-medium">{card.title}</span>
          <span className="flex items-center gap-1" style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}>
            <button type="button" className="rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)]" onClick={() => setAsking((a) => !a)}>{t('widgetWindow.ask')}</button>
            <button type="button" className="rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)]" onClick={() => { void widgetWindow('open'); }}>{t('widgetWindow.open')}</button>
            <button type="button" aria-label={t('widgetWindow.close')} className="rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)]" onClick={() => { void widgetWindow('close'); }}>×</button>
          </span>
        </header>
        {asking && (
          <form className="flex gap-1 px-2 py-1" onSubmit={ask} style={{ borderBottom: '1px solid var(--border)' }}>
            <input
              ref={fieldRef}
              className="min-w-0 flex-1 rounded px-2 py-1 text-xs"
              style={{ background: 'var(--bg-input, transparent)', border: '1px solid var(--border)' }}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('widgetWindow.ask')}
              aria-label={t('widgetWindow.ask')}
            />
            <button type="submit" className="rounded px-2 py-1 text-xs hover:bg-[var(--bg-hover)]">{t('widgetWindow.askSend')}</button>
          </form>
        )}
        <ArtifactInlinePreview artifact={{ ...card.artifact, display: 'widget' }} title={card.title} maxHeight={FRAME_MOST} />
      </div>
    </main>
  );
}
