// Copy link, on the Share dialog's general access row.

import { useEffect, useState } from 'react';
import Ico from '../Icons';
import { Button } from '../ui';
import { copyText } from '../../lib/clipboard';
import { useTranslation } from '../../../lib/i18n';

const COPIED_MS = 1400;

export function CopyLinkButton({ url, onCopied }) {
  const { t } = useTranslation('artifacts');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    if (!(await copyText(url))) return;
    onCopied?.();
    setCopied(true);
  };
  return (
    <Button size="sm" onClick={copy} title={url} className="shrink-0" data-testid="share-copy-link">
      <span aria-hidden="true" className="inline-flex">{copied ? Ico.check(14) : Ico.link(14)}</span>
      <span aria-live="polite">{copied ? t('publish.copied') : t('shareDialog.copyLink')}</span>
    </Button>
  );
}

export default CopyLinkButton;
