// The launch screen and onboarding look, shared by App's loading page and the
// web entry's Keycloak init gate, so every wait before the app looks the same.

import { useState } from 'react';
import Takeover from './cowork/components/ui/Takeover';
import { productName } from './lib/deploymentBrand';
import { useTranslation } from './lib/i18n';
import { STOCK_PRODUCT_NAME } from '../shared/product-name';
import { deriveBootStatus, launchDownloadPercent, type BootPhase } from '../shared/boot-status';
import type { UpdateCoordinatorState } from '../shared/update-coordinator';
import { launchShowDelay } from './lib/bootWelcome';
import { useOrgSwitch } from './lib/orgSwitch';
import { OrgSwitchTakeover } from './OrgSwitchTakeover';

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

/** The product name, the orb and one line naming the boot step. Fades in
 *  only once the launch has run past SHOW_AFTER_MS (lib/bootWelcome.ts). A
 *  launch that ends an organization switch keeps the switch screen instead,
 *  at once, as the veil already shows it. The web entry's sign-in gates pass
 *  no phase, so it defaults to theirs. */
export function WelcomeLoading({ phase = 'signingIn', update, leaving, onSkipUpdate }: {
  phase?: BootPhase;
  update?: Pick<UpdateCoordinatorState, 'applying' | 'launchHold' | 'shell'> | null;
  leaving?: boolean;
  /** Opens the app while an app update downloads. */
  onSkipUpdate?: () => void;
}) {
  const { t } = useTranslation('app');
  // Past the delay, a remount (App's screen after the sign-in gate's) shows at
  // once: fading in again would blink.
  const [delay] = useState(() => launchShowDelay(performance.now()));
  const state = leaving ? 'leaving' : delay ? 'entering' : undefined;
  const switching = useOrgSwitch();
  if (switching) return <OrgSwitchTakeover mode="replace" />;
  const percent = launchDownloadPercent(update);
  return (
    <div className="launch" data-state={state} style={state === 'entering' ? { animationDelay: `${delay}ms` } : undefined}>
      <Takeover
        title={productName(STOCK_PRODUCT_NAME)}
        status={deriveBootStatus(update, phase, t)}
        progress={percent === null ? { kind: 'indeterminate' } : { kind: 'percent', value: percent }}
        actions={update?.launchHold && !update.applying && onSkipUpdate ? { secondary: { label: t('bootStatus.skipUpdate'), onClick: onSkipUpdate } } : undefined}
      />
    </div>
  );
}
