// Known notice kinds use localized client copy. Other kinds use the fallback.

import i18n from '../../lib/i18n';

type RunKind = 'failed' | 'stopped' | 'succeeded';
type Notice = {
  kind: string;
  subject?: string | null;
  target?: { outcome?: string } | null;
  fallback?: { summary?: unknown } | null;
};

const RUN_KINDS: Partial<Record<string, RunKind>> = {
  'scheduled_run.failed': 'failed',
  'scheduled_run.stopped': 'stopped',
  'scheduled_run.succeeded': 'succeeded',
};

// The scheduled-run ending a notice reports ('failed', 'stopped' or
// 'succeeded'), or null for any other kind.
export function runKind(notice: Notice) {
  return RUN_KINDS[notice?.kind] || null;
}

export const msg = (key: string, vars?: Record<string, string | number>) =>
  i18n.t(`scheduleRunNotice.${key}`, { ns: 'projects', ...vars });

export function noticeText(notice: Notice) {
  const kind = runKind(notice);
  if (kind) {
    const outcome = notice.target?.outcome;
    if (outcome === 'task_refused' || outcome === 'partial_refusal') {
      const key = outcome === 'task_refused' ? 'taskRefused' : 'partialRefusal';
      const title = i18n.t(`scheduleStatus.${key}`, { ns: 'projects' });
      const body = notice.subject || msg('untitled');
      return { kind, title, body, line: `${body} · ${title}` };
    }
    if (kind === 'failed' && notice.target?.outcome === 'waiting_for_user') {
      const title = notice.subject || msg('untitled');
      const line = msg('waitingLine', { title });
      return { kind, title: msg('waitingTitle'), body: line, line };
    }
    const title = notice.subject || msg('untitled');
    return {
      kind,
      title: msg(`${kind}Title`),
      body: msg(`${kind}Body`, { title }),
      line: msg(`${kind}Toast`, { title }),
    };
  }
  const summary = notice?.fallback?.summary;
  const subject = typeof summary === 'string' && summary.trim() ? summary : notice?.subject || '';
  return {
    kind: null,
    title: msg('genericTitle'),
    body: subject,
    line: subject ? msg('genericLine', { subject }) : msg('genericTitle'),
  };
}
