import { diagnostic } from '../../../../shared/diagnostics';
// A ```mermaid fence drawn as an inline SVG (drawMermaid). Inline, because Copy
// as image and Download PNG read the SVG from the page.
//
// MarkdownCode caps the source (validateMermaidSource in ./utils) before it
// gets here.

import { useEffect, useState } from 'react';
import { ChartErrorState, ChartLoadingState } from './ChartStates';
import { useThemeVersion } from '../../hooks/useThemeVersion';
import { drawMermaid } from './drawMermaid';
import { readChartTheme } from './utils';

export function MessageMermaid({ source }) {
  const themeVersion = useThemeVersion();
  const [state, setState] = useState({ svg: null, error: null });

  useEffect(() => {
    const stop = new AbortController();
    drawMermaid(source, { theme: readChartTheme(), signal: stop.signal }).then(
      (svg) => { if (!stop.signal.aborted) setState({ svg, error: null }); },
      (e) => {
        if (stop.signal.aborted) return;
        diagnostic('renderer.cowork.components.markdown.MessageMermaid', 'ERROR', 'messagemermaid_render_error', '[MessageMermaid] render error', e);
        setState({ svg: null, error: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => stop.abort();
  }, [source, themeVersion]);

  if (state.error) return <ChartErrorState error={state.error} />;
  if (!state.svg) return <ChartLoadingState />;
  return (
    <div
      className="anton-mermaid-svg"
      // Mermaid's own output, sanitized by it at securityLevel 'strict'.
      dangerouslySetInnerHTML={{ __html: state.svg }}
    />
  );
}
