// Copy link, at the left of the Share dialog's footer. `joined` squares its
// right edge for the chevron beside it (link settings), as one split button.

import { useEffect, useState } from 'react';
import Ico from '../Icons';
import { Button } from '../ui';
import { copyText } from '../../lib/clipboard';
import { useTranslation } from '../../../lib/i18n';

const COPIED_MS = 1400;

type CopyLinkButtonProps = { url: string; onCopied?: () => void; joined?: boolean };

export function CopyLinkButton({ url, onCopied, joined = false }: CopyLinkButtonProps) {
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
    <Button
      size="sm"
      onClick={copy}
      title={url}
      className="shrink-0"
      style={joined ? { borderTopRightRadius: 0, borderBottomRightRadius: 0 } : undefined}
      data-testid="share-copy-link"
    >
      <span aria-hidden="true" className="inline-flex">{copied ? Ico.check(14) : Ico.link(14)}</span>
      <span aria-live="polite">{copied ? t('publish.copied') : t('shareDialog.copyLink')}</span>
    </Button>
  );
}

export default CopyLinkButton;
