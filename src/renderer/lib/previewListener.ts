/*
 * Whether this window loads HTML previews from the server's preview
 * listener. Only the main window allows it (its entry calls
 * allowPreviewListenerInThisWindow): the link routes need the window proof,
 * which only the main window's requests carry, and the widget windows' pages
 * do not allow frames on *.localhost.
 */
import { host } from '../platform/host';

let allowed = false;

export function allowPreviewListenerInThisWindow(): void {
  allowed = true;
}

export async function previewListenerUsable(): Promise<boolean> {
  if (!allowed || !host.supportsPreviewListener || typeof host.previewListenerAvailable !== 'function') return false;
  return host.previewListenerAvailable();
}
