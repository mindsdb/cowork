import { useId, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { copyText } from '../../lib/clipboard';

/* A start line, read-only, with Copy: a proposal's on its card, and on a
   Codex tab that opened Codex's picker, the go's, for the user to find or
   paste. */
export function StartLine({ text }: { text: string }) {
  const { t } = useTranslation('factory');
  const label = useId();
  const [copied, setCopied] = useState<boolean | null>(null);
  return <div className="flex flex-col gap-1">
    <div className="flex items-center justify-between gap-2">
      <span id={label} className="text-xs font-semibold text-ink-3">{t('asks.startLine')}</span>
      <Button variant="link" aria-describedby={label}
        onClick={async () => setCopied(await copyText(text))}>{t('asks.copy')}</Button>
    </div>
    <pre className="m-0 max-h-40 select-text overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-ink">{text}</pre>
    <span role="status" className="sr-only">{copied ? t('asks.copied') : ''}</span>
    {copied === false && <p role="alert" className="m-0 text-xs text-danger">{t('asks.copyFailed')}</p>}
  </div>;
}
