// The full Terms of Service and Privacy Policy, as a cover Takeover over the
// entry screen. The Takeover holds focus and makes the page behind inert;
// Escape closes it.

import { useEffect } from 'react';
import Takeover from '../../cowork/components/ui/Takeover';
import { TERMS_TEXT, PRIVACY_TEXT } from './legalText';
import { useTranslation } from '../../lib/i18n';

export function LegalViewer({ doc, onClose }: { doc: 'terms' | 'privacy'; onClose: () => void }) {
  const { t } = useTranslation('setup');
  const isTerms = doc === 'terms';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <Takeover
      mode="cover"
      width="diagnostics"
      mark={null}
      title={isTerms ? t('legal.terms') : t('legal.privacy')}
      actions={{ secondary: { label: t('legal.back'), onClick: onClose } }}
    >
      <pre className="m-0 box-border max-h-[55vh] w-full select-text overflow-y-auto whitespace-pre-wrap rounded-card border border-solid border-line bg-surface p-4 text-start font-sans text-xs leading-relaxed text-ink-2">
        {isTerms ? TERMS_TEXT : PRIVACY_TEXT}
      </pre>
    </Takeover>
  );
}
