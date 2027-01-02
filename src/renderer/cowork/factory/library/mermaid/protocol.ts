export type MermaidReply =
  | { type: 'mermaid-ready'; token: string }
  | { type: 'mermaid-error'; token: string }
  | { type: 'mermaid-result'; token: string; svg: string; alt: string };

export interface MermaidRequest {
  type: 'mermaid-render';
  token: string;
  source: string;
}

function hasToken(data: unknown, token: string): data is Record<string, unknown> {
  return typeof data === 'object' && data !== null && 'token' in data && data.token === token;
}

export function readMermaidRequest(data: unknown, token: string): MermaidRequest | null {
  if (!hasToken(data, token) || data.type !== 'mermaid-render' || typeof data.source !== 'string') return null;
  return { type: 'mermaid-render', token, source: data.source };
}

export function readMermaidReply(data: unknown, token: string): MermaidReply | null {
  if (!hasToken(data, token)) return null;
  if (data.type === 'mermaid-ready' || data.type === 'mermaid-error') return { type: data.type, token };
  if (data.type === 'mermaid-result' && typeof data.svg === 'string' && data.svg.length > 0 && typeof data.alt === 'string') {
    return { type: 'mermaid-result', token, svg: data.svg, alt: data.alt };
  }
  return null;
}
