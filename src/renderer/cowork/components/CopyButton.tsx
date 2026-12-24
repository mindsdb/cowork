// A Copy button that says Copied, or that it could not copy, for a moment
// after a press. It has its own click handler, so it works in a portal, where
// MarkdownContent's delegated copy listener does not reach.
import { useEffect, useState } from 'react';
import Ico from './Icons';
import { Button } from './ui';
import { copyText } from '../lib/clipboard';
import { useTranslation } from '../../lib/i18n';

const SAID_MS = 1200;

/** `label` names what is copied, for a screen reader. */
export function CopyButton({ text, label, className }: { text: string; label?: string; className?: string }) {
  const { t } = useTranslation('chat');
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (status === 'idle') return undefined;
    const timer = setTimeout(() => setStatus('idle'), SAID_MS);
    return () => clearTimeout(timer);
  }, [status]);
  const shown = { idle: t('figure.copy'), copied: t('figure.copied'), failed: t('figure.copyFailed') }[status];
  return (
    <Button
      size="xs"
      variant="subtle"
      className={className}
      aria-label={status === 'idle' ? label : shown}
      onClick={() => { void copyText(text).then((ok) => setStatus(ok ? 'copied' : 'failed')); }}
    >
      {status === 'copied' ? Ico.check(12) : Ico.copy(12)}
      {shown}
    </Button>
  );
}

export default CopyButton;
