import { StrictMode, type ReactNode } from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import { useTranslation } from './lib/i18n';

function RecoveryScreen() {
  const { t } = useTranslation('shell');
  return (
    <main className="fixed inset-0 grid place-items-center overflow-auto bg-surface p-6 text-center font-body text-ink">
      <div>
        <h1 role="alert" className="mb-4 text-lg font-semibold">{t('common.renderFailed')}</h1>
        <button type="button" className="btn primary" onClick={() => window.location.reload()}>
          {t('common.reloadApp')}
        </button>
      </div>
    </main>
  );
}

// Keep recovery outside the session and application providers so it can
// still render when a provider itself fails.
export function AppRoot({ children }: { children: ReactNode }) {
  return (
    <StrictMode>
      <ErrorBoundary scope="renderer.app" fallback={<RecoveryScreen />}>
        {children}
      </ErrorBoundary>
    </StrictMode>
  );
}
