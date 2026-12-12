// The full Terms of Service and Privacy Policy, in an arcade-styled dialog.

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { TERMS_TEXT, PRIVACY_TEXT } from './legalText';
import { useTranslation } from '../../lib/i18n';

/**
 * Accessible modal for the full legal documents. Owns its own focus
 * management (focus in on open, trap Tab within the dialog, Escape to
 * close, restore focus to the trigger on close) so callers stay simple.
 */
export function LegalViewer({ doc, onClose }: { doc: 'terms' | 'privacy'; onClose: () => void }) {
  const { t } = useTranslation('setup');
  const isTerms = doc === 'terms';
  const dialogRef = useRef<HTMLDivElement>(null);
  const backBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    backBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key !== 'Tab') return;
      // Trap Tab within the dialog's focusable elements.
      const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusables || focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      prevFocus?.focus?.();
    };
  }, [onClose]);

  // Portaled to <body> so it floats above the titlebar drag overlay.
  return createPortal(
    <div className="arc-legal-overlay" onClick={onClose}>
      <div
        className="arc-legal"
        role="dialog"
        aria-modal="true"
        aria-label={isTerms ? t('legal.terms') : t('legal.privacy')}
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="arc-legal-head">
          <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.18em', color: 'var(--arc-cyan, #3dd6f5)' }}>
            {isTerms ? t('legal.termsHeading') : t('legal.privacyHeading')}
          </span>
          <button type="button" className="arc-btn-ghost" onClick={onClose} ref={backBtnRef}>
            {t('legal.back')}
          </button>
        </div>
        <div className="arc-legal-body">
          <pre>{isTerms ? TERMS_TEXT : PRIVACY_TEXT}</pre>
        </div>
      </div>
    </div>,
    document.body,
  );
}
