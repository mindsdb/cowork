// Welcome loading view and onboarding look, shared by App's loading page and
// the web entry's Keycloak init gate so a reload never paints an empty page.

import Takeover from './cowork/components/ui/Takeover';
import { productName } from './lib/deploymentBrand';
import { useTranslation } from './lib/i18n';
import { STOCK_PRODUCT_NAME } from '../shared/product-name';

/**
 * Map skin + theme to the onboarding shell's look. arcade.css reads
 * body[data-arcade-preset]: 'midnight'/'daylight' = clean (Inter, no CRT),
 * 'gameboy' = 8-bit light, default (no preset) = 8-bit dark CRT.
 * Reads the theme from body[data-theme] and writes the preset attribute.
 */
export function applyArcadePreset(skin: string): void {
  const theme = document.body.dataset.theme === 'light' ? 'light' : 'dark';
  const preset = skin === '8bit'
    ? (theme === 'light' ? 'gameboy' : null)         // null → default arcade dark
    : (theme === 'light' ? 'daylight' : 'midnight'); // clean / "normal"
  if (preset) document.body.dataset.arcadePreset = preset;
  else delete document.body.dataset.arcadePreset;
}

/** The welcome orb and title, with an optional boot status line under them. */
export function WelcomeLoading({ status }: { status?: string | null }) {
  const { t } = useTranslation('app');
  return <Takeover title={t('shell.welcome', { product: productName(STOCK_PRODUCT_NAME) })} status={status} />;
}
