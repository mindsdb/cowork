const PREVIEW_HOST = /^[a-z0-9]{1,63}\.localhost$/;

/* Whether a hostname is one of the server's preview listener hosts: one
   label under localhost. Chromium treats a single trailing dot as the same
   host, so it is dropped before the check. */
export function isPreviewListenerHost(hostname: string): boolean {
  return PREVIEW_HOST.test(hostname.endsWith('.') ? hostname.slice(0, -1) : hostname);
}
