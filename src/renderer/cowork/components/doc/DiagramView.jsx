// DiagramView — a doc's Mermaid source drawn as a picture, or what is wrong with it.
//
// The SVG shows through an <img>: no script, handler or link in it works, and
// it fetches nothing. An image cannot use the app's bundled fonts, so the
// text is drawn in the system's, which is also what Mermaid measures with.
import { createContext, memo, useContext, useLayoutEffect, useRef, useState } from 'react';
import { drawMermaid, svgImage } from '../markdown/drawMermaid';
import { useThemeVersion } from '../markdown/MessageChart';
import { readChartTheme, validateMermaidSource } from '../markdown/utils';
import { useTranslation } from '../../../lib/i18n';

/**
 * The doc's saved theme, as text: every save brings an equal theme in a new
 * object, and that must not render the diagrams again. A diagram reads its
 * colours from the page but cannot see them change; a theme being tried out in
 * the colour picker does not come here, or every diagram would draw again on
 * each step of a drag.
 */
export const DocThemeContext = createContext(null);

const SYSTEM_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

// The last pictures shown. A block is created anew when the doc stops or starts
// being editable and when its tab is opened; its picture must be there at once,
// or the page would jump while every diagram draws again.
const KEPT = 50;
const pictures = new Map();

function keep(key, picture) {
  pictures.delete(key);
  pictures.set(key, picture);
  if (pictures.size > KEPT) pictures.delete(pictures.keys().next().value);
}

/** The first line of a drawing error, which says where the source is wrong. */
const reasonOf = (error) => String(error?.message ?? error).split('\n')[0].trim().replace(/:$/, '');

function DiagramError({ message, source }) {
  return (
    <div className="doc-diagram__error">
      <p role="status">{message}</p>
      {source.trim() && <pre><code>{source}</code></pre>}
    </div>
  );
}

function DiagramView({ source }) {
  const { t } = useTranslation('docs');
  const box = useRef(null);
  const themeVersion = useThemeVersion();
  const docTheme = useContext(DocThemeContext);
  // What was drawn last, kept while a new source or theme is being drawn:
  // { picture } or { reason }, the reason empty when Mermaid gives none.
  const [drawn, setDrawn] = useState(null);
  const { error: refused } = validateMermaidSource(source, { maxNodes: Infinity });

  // Before the browser paints, so a kept picture shows without a blank frame.
  useLayoutEffect(() => {
    if (refused) return undefined;
    const theme = { ...readChartTheme(box.current), fontBody: SYSTEM_FONT };
    const key = JSON.stringify([source, theme]);
    const kept = pictures.get(key);
    if (kept) {
      keep(key, kept);
      setDrawn({ picture: kept });
      return undefined;
    }
    const stop = new AbortController();
    drawMermaid(source, { theme, forDoc: true, signal: stop.signal }).then((svg) => {
      const picture = svgImage(svg);
      keep(key, picture);
      if (!stop.signal.aborted) setDrawn({ picture });
    }).catch((error) => {
      if (!stop.signal.aborted) setDrawn({ reason: reasonOf(error) });
    });
    return () => stop.abort();
  }, [source, themeVersion, docTheme, refused]);

  let failure = refused;
  if (!failure && drawn && !drawn.picture) {
    failure = drawn.reason ? t('diagram.failedReason', { reason: drawn.reason }) : t('diagram.failed');
  }
  let content;
  if (failure) content = <DiagramError message={failure} source={source} />;
  else if (drawn) {
    content = <img {...drawn.picture} alt={t('diagram.label')} draggable={false} onError={() => setDrawn({ reason: '' })} />;
  } else content = <div className="doc-diagram__loading" role="status">{t('diagram.loading')}</div>;
  return <div className="doc-diagram" ref={box}>{content}</div>;
}

// The canvas renders on every selection change and save; a diagram has one prop.
export default memo(DiagramView);
