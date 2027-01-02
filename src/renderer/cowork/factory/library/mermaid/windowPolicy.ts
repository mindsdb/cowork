import pin from './windowHash.json';

/* A srcdoc inherits the desktop policy. In a policy that still uses unsafe-inline,
   adding its first hash would turn off every other inline script. */
export function withLibraryMermaidHash(html: string): string {
  return html.replace(/(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]+)(")/i,
    (_meta, opening: string, policy: string, closing: string) => {
      const parts = policy.split(';').map((part) => {
        const [directive, ...sources] = part.trim().split(/\s+/);
        if (directive !== 'script-src' || sources.includes("'unsafe-inline'")) return part;
        const hash = `'sha256-${pin.sha256}'`;
        return sources.includes(hash) ? part : `${part.trimEnd()} ${hash}`;
      });
      return opening + parts.join(';') + closing;
    });
}
