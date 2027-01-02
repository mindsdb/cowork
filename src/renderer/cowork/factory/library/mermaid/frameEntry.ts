import mermaid from 'mermaid';

import { isPreviewToken, PREVIEW_TOKEN_META_NAME } from '../../../preview/runtime/protocol';
import { prepareMermaidImage } from './image';
import { readMermaidRequest, type MermaidReply } from './protocol';

function startFrame() {
  const meta = document.querySelector(`meta[name="${PREVIEW_TOKEN_META_NAME}"]`);
  const token = meta?.getAttribute('content');
  meta?.remove();
  if (!isPreviewToken(token) || window.parent === window) return;

  const parentWindow = window.parent;
  const post = (reply: MermaidReply) => parentWindow.postMessage(reply, '*');
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    secure: [...(mermaid.mermaidAPI.defaultConfig.secure ?? []), 'htmlLabels', 'flowchart'],
  });
  const receive = async (event: MessageEvent<unknown>) => {
    if (event.source !== parentWindow) return;
    const request = readMermaidRequest(event.data, token);
    if (!request) return;
    window.removeEventListener('message', receive);
    try {
      const { svg } = await mermaid.render('library-diagram', request.source);
      post({ type: 'mermaid-result', token: request.token, ...prepareMermaidImage(svg) });
    } catch {
      post({ type: 'mermaid-error', token: request.token });
    }
  };
  window.addEventListener('message', receive);
  post({ type: 'mermaid-ready', token });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startFrame, { once: true });
else startFrame();
