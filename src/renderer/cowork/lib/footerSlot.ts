import type { UpdateBanner } from '../../../shared/update-banner';

export interface FooterSlot {
  kind: 'usage' | 'update';
  tone: 'quiet' | 'ready' | 'warn' | 'danger';
}

interface Gauge {
  state: string;
  tone?: string;
}

/* The account row has room for one thing beside the name. Usage about to stop
   the next task comes first, because an update can wait: it is still in the
   menu, and installs itself when the app quits. Then an update, then the usage. */
export function footerSlot(gauge: Gauge | null | undefined, banner: Pick<UpdateBanner, 'tone'> | null | undefined): FooterSlot | null {
  const usage = gauge?.state === 'ready';
  if (usage && (gauge.tone === 'warn' || gauge.tone === 'danger')) return { kind: 'usage', tone: gauge.tone };
  if (banner) return { kind: 'update', tone: banner.tone === 'error' ? 'warn' : banner.tone === 'progress' ? 'quiet' : 'ready' };
  return usage ? { kind: 'usage', tone: 'quiet' } : null;
}
