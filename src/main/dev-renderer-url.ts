/* Where an unpackaged run under `npm run dev` (VITE_DEV=1) loads its page:
   VITE_RENDERER_URL when set, else the Vite dev server on VITE_RENDERER_PORT
   (5173 by default). The URL follows the port: Vite and the server's allowed
   origins both use VITE_RENDERER_PORT, so a second checkout run on its own
   port must load its own Vite, not the page another checkout serves on 5173. */
export function devRendererUrl(env: Record<string, string | undefined>): { url: string; port: string } {
  const port = env.VITE_RENDERER_PORT || '5173';
  return { url: env.VITE_RENDERER_URL || `http://localhost:${port}`, port };
}
