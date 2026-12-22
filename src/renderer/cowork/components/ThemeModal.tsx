/*
 * Display modal — pick light/dark theme + style (Normal / 8-Bit). Opened
 * from the bottom-right corner button. Theme/style changes apply live (the
 * parent's setTheme/setSkin persist + repaint via App.jsx effects), so
 * there's no Apply/Cancel — close when you like the look.
 *
 * Coding mode has its own bare toggle next to this modal's corner button
 * (App.jsx) — not offered here, so there's one control for it, not two.
 *
 * "Custom" lives in Settings → Appearance (it needs the token recipe editor),
 * so it's intentionally not offered here — this is the quick theme + 8-bit
 * switch. Under a deployment brand's style lock it offers the theme alone,
 * and whatever an org has locked for its members (`orgLocks`) is
 * shown as set by the organization instead of offered.
 */

import { Modal, ModalHeader, ModalBody } from './ui/Modal';
import { SKINS, SKIN_LOCKED } from '../../lib/skins';
import { useTranslation } from '../../lib/i18n';

const STYLE_OPTIONS = SKINS.filter((s) => s.id !== 'custom'); // Normal / 8-Bit

function Choice({ active, onClick, children }: React.PropsWithChildren<{ active: boolean; onClick: () => void }>) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="flex-1 py-2.5 px-3 rounded-[10px] cursor-pointer text-13 font-semibold tracking-[0.02em] [transition:background_var(--dur-hover),border-color_var(--dur-hover),color_var(--dur-hover)]"
      style={{
        // Theme tokens, so a custom background's derived ink and accent
        // (lib/customTheme.ts) keep these readable.
        border: active ? '1px solid var(--accent)' : '1px solid var(--line-2)',
        background: active ? 'var(--accent-bg)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--ink)',
      }}
    >
      {children}
    </button>
  );
}

function Group({ label, children }: React.PropsWithChildren<{ label: string }>) {
  return (
    <div>
      <div className="mb-2 text-sm font-medium text-ink-2">
        {label}
      </div>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}

type ThemeModalProps = {
  open: boolean;
  onClose: () => void;
  theme: string;
  onThemeChange: (theme: 'light' | 'dark') => void;
  skin: string;
  onSkinChange: (skin: string) => void;
  orgLocks?: { theme?: boolean; style?: boolean } | null;
};

export default function ThemeModal({
  open, onClose, theme, onThemeChange, skin, onSkinChange, orgLocks = null,
}: ThemeModalProps) {
  const { t } = useTranslation('shell');
  const themeLocked = orgLocks?.theme === true;
  const styleLocked = orgLocks?.style === true;
  return (
    <Modal open={open} onClose={onClose} size="sm" labelledBy="theme-modal-title">
      <ModalHeader id="theme-modal-title" title={t('themeModal.title')} subtitle={SKIN_LOCKED ? t('themeModal.subtitleThemeOnly') : t('themeModal.subtitle')} onClose={onClose} />
      <ModalBody>
        <div className="flex flex-col gap-5">
          {!themeLocked && (
            <Group label={t('themeModal.theme')}>
              <Choice active={theme === 'light'} onClick={() => onThemeChange('light')}>{t('themeModal.light')}</Choice>
              <Choice active={theme === 'dark'} onClick={() => onThemeChange('dark')}>{t('themeModal.dark')}</Choice>
            </Group>
          )}
          {(themeLocked || (styleLocked && !SKIN_LOCKED)) && (
            <p className="m-0 text-sm text-ink-3">
              {themeLocked && (styleLocked || SKIN_LOCKED)
                ? t('themeModal.setByOrg.themeAndStyle')
                : themeLocked ? t('themeModal.setByOrg.theme') : t('themeModal.setByOrg.style')}
            </p>
          )}
          {!SKIN_LOCKED && !styleLocked && (
            <Group label={t('themeModal.style')}>
              {STYLE_OPTIONS.map((s) => (
                <Choice key={s.id} active={skin === s.id} onClick={() => onSkinChange(s.id)}>
                  {t(`themeModal.skins.${s.id}`, { defaultValue: s.label })}
                </Choice>
              ))}
            </Group>
          )}
        </div>
      </ModalBody>
    </Modal>
  );
}
