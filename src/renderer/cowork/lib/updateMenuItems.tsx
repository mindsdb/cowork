import { Download, X } from 'lucide-react';
import { Icon } from '../components/ui/Icon';
import type { MenuItem } from '../components/ui/Menu';
import { debInstallStep, type UpdateBanner, type UpdateBannerAction } from '../../../shared/update-banner';
import type { Translate } from '../../../shared/i18n/translate';
import { STOCK_PRODUCT_NAME } from '../../../shared/product-name';
import { sharedTranslator } from '../../lib/i18n';

/* The pending update as menu rows, for every menu the sidebar's footer opens:
   what it is and what a click does, plus the way to dismiss the one notice
   that can be. `t` is the shell translator. */
export function updateMenuItems(
  t: Translate,
  banner: UpdateBanner | null | undefined,
  { onAction, onDismiss }: { onAction?: (action: UpdateBannerAction) => void; onDismiss?: () => void },
): MenuItem[] {
  if (!banner) return [];
  const failed = banner.tone === 'error';
  return [
    {
      id: 'update',
      icon: <span className={`inline-flex ${failed ? 'text-warning-text' : 'text-accent'}`}><Icon of={Download} size={14} /></span>,
      label: banner.title,
      hint: banner.actionLabel && <span className={failed ? 'text-warning-text' : 'text-accent'}>{banner.actionLabel}</span>,
      title: banner.dismissible
        ? t(banner.version ? 'sidebar.update.manualTooltipVersion' : 'sidebar.update.manualTooltip', {
          product: STOCK_PRODUCT_NAME,
          version: banner.version ?? '',
          step: banner.debInstaller ? debInstallStep(banner.version, sharedTranslator('app')) : t('sidebar.update.openToUpdate'),
        })
        : banner.hint,
      disabled: banner.disabled,
      onClick: () => { if (banner.action) onAction?.(banner.action); },
    },
    ...(banner.dismissible
      ? [{ id: 'dismiss-update', icon: <Icon of={X} size={14} />, label: t('sidebar.update.dismiss'), onClick: onDismiss }]
      : []),
  ];
}
