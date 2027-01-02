import { useId, useState } from 'react';
import type { UserTerminalSettings, UserTerminalSettingsChange } from '../../../shared/user-terminal';
import { useTranslation } from '../../lib/i18n';
import { host } from '../../platform/host';
import Button from '../components/ui/Button';
import Select from '../components/ui/Select';
import Switch from '../components/ui/Switch';
import { changeTerminalSettings, loadTerminalSettings, useTerminalSettings } from './terminalSettings';
import { shellName } from './userTerminalLabels';

/* The Default shell select's value for "your login shell". */
const LOGIN_SHELL = 'login';

/* The select's value: a pick of the login shell itself, as after a chsh to
   the picked shell, reads as the login shell. */
function pickedShell(settings: UserTerminalSettings): string {
  return settings.defaultShell === null || settings.defaultShell === settings.loginShell ? LOGIN_SHELL : settings.defaultShell;
}

/*
 * Settings › Factory › Terminal: the shell a new tab starts and Screen reader
 * mode for every tab in the Terminal panel. Desktop main keeps both and offers only the
 * shells /etc/shells lists; open tabs keep their shell, and Screen reader mode
 * applies to open tabs at once.
 */
export function TerminalSettingsPane() {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const { settings, failed } = useTerminalSettings();
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  async function change(next: UserTerminalSettingsChange) {
    if (saving) return;
    setSaving(true);
    setSaveFailed(false);
    try {
      await changeTerminalSettings(next);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  }

  const options = settings ? [
    { value: LOGIN_SHELL, label: t('userTerminal.settings.loginShell', { shell: shellName(settings.loginShell) }) },
    ...settings.shells.filter((shell) => shell !== settings.loginShell).map((shell) => ({ value: shell, label: shell })),
  ] : [];

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3.5">
      <h2 id={titleId} className="font-body text-[22px] font-semibold text-ink m-0">{t('userTerminal.settings.title')}</h2>
      {!settings && failed && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span className="text-ink-2">{t('userTerminal.settings.loadFailed')}</span>
          <Button size="sm" variant="subtle" onClick={() => void loadTerminalSettings()}>{t('userTerminal.retry')}</Button>
        </div>
      )}
      {!settings && !failed && <p role="status" className="m-0 text-sm text-ink-3">{t('userTerminal.settings.loading')}</p>}
      {saveFailed && <p role="alert" className="m-0 text-sm text-ink-2">{t('userTerminal.settings.saveFailed')}</p>}
      {settings && (
        <div role="group" aria-labelledby={titleId + '-tabs'} aria-busy={saving} className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
          <h3 id={titleId + '-tabs'} className="mb-0.5 mt-3.5 text-base font-semibold text-ink">{t('userTerminal.settings.tabs')}</h3>
          {/* Each row puts its words in the free width and its control at the right
              end of a 340 px column. */}
          <div className="grid grid-cols-[1fr_340px] items-center border-0 border-b border-solid border-surface-2 py-[13px]">
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold text-ink">{t('userTerminal.settings.defaultShell')}</div>
              <p id={titleId + '-shell-help'} className="m-0 mt-0.5 text-sm text-ink-3">{t('userTerminal.settings.defaultShellHelp')}</p>
            </div>
            <Select
              size="sm"
              className="w-auto justify-self-end"
              ariaLabel={t('userTerminal.settings.defaultShell')}
              aria-describedby={titleId + '-shell-help'}
              value={pickedShell(settings)}
              options={options}
              disabled={saving}
              menuMinWidth={220}
              onValueChange={(value) => void change({ defaultShell: value === LOGIN_SHELL ? null : value })}
            />
          </div>
          <div className="grid grid-cols-[1fr_340px] items-center py-[13px]">
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold text-ink">{t('userTerminal.settings.screenReader')}</div>
              <p id={titleId + '-reader-help'} className="m-0 mt-0.5 text-sm text-ink-3">{t(host.isMac() ? 'userTerminal.settings.screenReaderHelpMac' : 'userTerminal.settings.screenReaderHelp')}</p>
            </div>
            <Switch
              className="justify-self-end"
              checked={settings.screenReaderMode}
              aria-label={t('userTerminal.settings.screenReader')}
              aria-describedby={titleId + '-reader-help'}
              disabled={saving}
              onCheckedChange={(checked: boolean) => void change({ screenReaderMode: checked })}
            />
          </div>
        </div>
      )}
    </section>
  );
}
