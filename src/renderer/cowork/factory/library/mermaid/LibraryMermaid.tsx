import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '../../../../lib/i18n';
import { useImageZoom, type ZoomImage } from '../ImageZoom';
import { buildPreviewSrcdoc, PREVIEW_FRAME_NAME, PREVIEW_SANDBOX, previewFramePolicy } from '../../../preview/frameDocument';
import { PREVIEW_PARENT_LIMITS } from '../../../preview/limits';
import { newPreviewToken } from '../../../preview/runtime/protocol';
import { loadMermaidBundle } from './bundle';
import { readMermaidReply } from './protocol';

type View = { kind: 'loading' | 'source' } | { kind: 'frame'; srcdoc: string } | { kind: 'image'; url: string; alt: string };

interface LibraryMermaidProps {
  source: string;
  dataLine?: number;
  children: ReactNode;
}

/** Keyed to the fence's source. Each drawing gets its own frame, token, and image URL. */
export function LibraryMermaid({ source, dataLine, children }: LibraryMermaidProps) {
  const { t } = useTranslation('chat');
  const { t: tReader } = useTranslation('factory');
  const frame = useRef<HTMLIFrameElement>(null);
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [sourceOpen, setSourceOpen] = useState(false);
  const failed = view.kind === 'source';
  const label = t('markdown.chart.diagramLabel');
  const image = useRef<HTMLImageElement>(null);
  const zoomButton = useRef<HTMLButtonElement>(null);
  const zoomImage = useMemo<ZoomImage | null>(() => (view.kind === 'image'
    ? { url: view.url, alt: view.alt || label, title: view.alt || label, vector: true, background: 'white' } : null), [view, label]);
  /* The view follows the diagram by its source, so a new version that draws
     it again keeps an open view. A diagram shown as source offers no zoom. */
  const zoomKey = `diagram:${source}`;
  const openZoom = useImageZoom(failed ? null : zoomKey, zoomImage);

  useLayoutEffect(() => {
    if (failed) return;
    const token = newPreviewToken();
    let finished = false;
    let sent = false;
    let imageUrl: string | undefined;
    let timer: number | undefined;

    function finish() {
      finished = true;
      window.clearTimeout(timer);
      window.removeEventListener('message', receive);
    }

    function showSource() {
      if (finished) return;
      finish();
      setView({ kind: 'source' });
    }

    function receive(event: MessageEvent<unknown>) {
      const sender = frame.current?.contentWindow;
      if (!sender || event.source !== sender) return;
      const message = readMermaidReply(event.data, token);
      if (!message) return;
      if (message.type === 'mermaid-ready') {
        if (sent) return;
        sent = true;
        window.clearTimeout(timer);
        timer = window.setTimeout(showSource, PREVIEW_PARENT_LIMITS.progressTimeoutMs);
        // An opaque-origin frame can only be addressed with '*'.
        sender.postMessage({ type: 'mermaid-render', token, source }, '*');
      } else if (sent) {
        if (message.type === 'mermaid-error') {
          showSource();
        } else {
          imageUrl = URL.createObjectURL(new Blob([message.svg], { type: 'image/svg+xml' }));
          finish();
          setView({ kind: 'image', url: imageUrl, alt: message.alt });
        }
      }
    }

    window.addEventListener('message', receive);
    loadMermaidBundle().then((bundle) => {
      if (finished) return;
      const srcdoc = buildPreviewSrcdoc({ ...bundle, policy: previewFramePolicy(bundle.scriptSha256), token });
      timer = window.setTimeout(showSource, PREVIEW_PARENT_LIMITS.readyTimeoutMs);
      setView({ kind: 'frame', srcdoc });
    }).catch(showSource);

    return () => {
      finish();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [source, failed]);

  // The line link and its highlight stay on the same block while the image loads.
  // A click on the image bubbles here and opens the view, as the Zoom button does.
  return (
    <div data-line={dataLine} data-mermaid-source={source} role="presentation"
      onClick={openZoom ? event => { if (image.current && event.target === image.current) openZoom(image.current, zoomButton.current, event); } : undefined}>
      {view.kind === 'image' ? (
        <>
          <img ref={image} className={openZoom ? 'block h-auto max-w-full cursor-zoom-in bg-white' : 'block h-auto max-w-full bg-white'}
            data-line={dataLine} alt={view.alt || label} src={view.url} onError={() => setView({ kind: 'source' })} />
          <button type="button" className="anton-code-block-copy" aria-expanded={sourceOpen}
            onClick={() => setSourceOpen(open => !open)}>
            {t(sourceOpen ? 'markdown.chart.hideSource' : 'markdown.chart.showSource')}
          </button>
          {openZoom && (
            <button ref={zoomButton} type="button" className="anton-code-block-copy" data-zoom-key={zoomKey}
              aria-label={view.alt ? tReader('reader.zoomDiagramNamed', { alt: view.alt }) : undefined}
              onClick={() => image.current && openZoom(image.current, zoomButton.current)}>
              {tReader('reader.zoomDiagram')}
            </button>
          )}
          {sourceOpen && children}
        </>
      ) : children}
      {view.kind === 'frame' && (
        <iframe ref={frame} name={PREVIEW_FRAME_NAME} sandbox={PREVIEW_SANDBOX} srcDoc={view.srcdoc}
          title={label} aria-hidden="true" tabIndex={-1}
          className="pointer-events-none invisible fixed left-0 top-0 h-screen w-screen border-0" />
      )}
    </div>
  );
}
