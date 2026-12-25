/* The sidecar's answers to a Library page's tray reads for a page whose tray
   holds nothing, for tests whose sidecar serves the page and not its tray.
   The page's right panel reads the tray as the page opens. */
import { FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_SENDS_PATH } from '../../../../shared/factory-contract';

/* The empty notes list or sends list `url` asks for, or null for any other route. */
export function emptyTrayAnswer(url: string): Response | null {
  const { pathname } = new URL(url);
  if (pathname.endsWith(FACTORY_TRAY_NOTES_PATH)) return Response.json({ notes: [], writer: null, returned: null });
  if (pathname.endsWith(FACTORY_TRAY_SENDS_PATH)) return Response.json({ sends: [] });
  if (/\/factory\/library\/pages\/[^/]+\/threads$/.test(pathname)) return Response.json([]);
  return null;
}
