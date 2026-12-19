import { useEffect, useState } from 'react';
import { Section, SettingsGroup } from './settingsLayout';
import { Switch } from '../../components/ui/Switch';
import Select from '../../components/ui/Select';
import Button from '../../components/ui/Button';
import Badge from '../../components/ui/Badge';
import { fetchComputerStatus } from '../../api';
import { host } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { TALK_SHORTCUT_CHOICES } from '../../../../shared/computer-contract';
import { STOCK_PRODUCT_NAME } from '../../../../shared/product-name';
import { productName } from '../../../lib/deploymentBrand';

const HELPER_BUILD_COMMAND = 'swift build -c release --product CoworkComputerHelper --package-path native/computer-helper';
const WINDOWS_HELPER_BUILD_COMMAND = 'bash scripts/build-computer-helper-windows.sh x64';
import { setAskBefore, useAskBefore } from '../../lib/voice/computerAskPrefs';
import { ASK_CATEGORIES } from '../../../../shared/voice-risky-actions';

/* Settings > Agent > Computer control ("Talk to your Mac", ENG-5748; "Talk to
   your PC", ENG-5822). Shown only on a shell that ships the helper
   (host.supportsComputerControl). What differs on Windows comes from main's
   status (`os`, `asks`, `shortcutChoices`): the words say "PC", the only
   permission row is the microphone, in Windows Settings, and the talk
   shortcuts are Windows' own.

   One switch, `computer_control_enabled`, off by default and saved with the
   rest of the form; main reads it back from the server after the save
   (api.js updateSettings) and starts or stops the helper, the bridge and the
   widget. Under zero data retention the switch is off and locked, as voice is.

   With it on: a row for each permission the OS asks for (on a Mac Screen Recording,
   Accessibility, Microphone) with its state and a link to its pane in System
   Settings, the note that macOS may want the app reopened after Screen
   Recording, and the hold-to-talk shortcut. Voice runs only where the voice
   call does (MindsHub as the model provider, not under ZDR); elsewhere one
   line says typing still works.

   The group always says, in plain words, what is sent and to whom: the
   screen (password fields blacked out) and the app in front's accessibility
   text go to the person's own model provider; voice goes to MindsHub only
   while the key is held; and what runs the safety checks, from the server's
   GET /computer/status (`decisions_model`). No model is chosen here: every
   model comes from the providers already configured.

   Under the switch, "Ask before": one switch per category of clicks that
   wait for the person's yes (computerAskPrefs.js, the shared table in
   voice-risky-actions.ts): deleting something on by default, buying or
   paying and sending, posting or calling off. Saved on this device at once. */

const ASK_LABELS = { delete: 'settings.askDelete', buy: 'settings.askBuy', send: 'settings.askSend' };

const SHORTCUT_LABELS = {
  'ctrl+space': '⌃ Space',
  'alt+space': '⌥ Space',
  'ctrl+alt+space': '⌃⌥ Space',
  'cmd+shift+space': '⇧⌘ Space',
  'ctrl+shift+space': '⌃⇧ Space',
};

const WINDOWS_KEY_NAMES = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', space: 'Space' };

/** A talk shortcut as the keyboard spells it: ⌃⌥ Space on a Mac, Ctrl+Alt+Space on a PC. */
export function shortcutLabel(shortcut, os = 'darwin') {
  if (os === 'win32') return String(shortcut).split('+').map((k) => WINDOWS_KEY_NAMES[k] || k.toUpperCase()).join('+');
  return SHORTCUT_LABELS[shortcut] || shortcut;
}

/* An older shell's status names no permissions: a Mac's three. */
const PERMISSIONS = ['screen', 'accessibility', 'microphone'];

/* The server's reasons this build knows. Any other one keeps the switch off
   and locked with one general line, as main keeps the feature off for it. */
const KNOWN_REASONS = new Set([null, undefined, 'not_desktop', 'not_registered', 'disabled', 'zdr_restricted', 'agent_unsupported', 'org_disabled']);

/** An unpackaged run without the helper: how to build it, in place of the section. */
export function ComputerHelperNotBuilt() {
  const { t } = useTranslation('computer');
  const pc = host.computerOs() === 'win32';
  const subtitle = pc
    ? t('settings.helperNotBuiltPc', { command: WINDOWS_HELPER_BUILD_COMMAND })
    : t('settings.helperNotBuilt', { command: HELPER_BUILD_COMMAND });
  return (
    <SettingsGroup title={t('settings.title')}>
      <Section title={t('settings.helperNotBuiltTitle')} subtitle={subtitle} />
    </SettingsGroup>
  );
}

export default function ComputerSettingsSection({ settings, setSetting, agentLabel = 'Anton', zdr = false, zdrUnknown = false, providerName = '' }) {
  const { t } = useTranslation('computer');
  const [status, setStatus] = useState(null);
  const [server, setServer] = useState(null);
  const askBefore = useAskBefore();

  useEffect(() => {
    let live = true;
    const read = () => {
      Promise.all([host.computerControl.getStatus().catch(() => null), fetchComputerStatus()]).then(([desktop, fromServer]) => {
        if (!live) return;
        if (desktop) setStatus(desktop);
        setServer(fromServer);
      });
    };
    read();
    const off = host.computerControl.onStatus((next) => setStatus(next));
    window.addEventListener('focus', read);
    return () => {
      live = false;
      off();
      window.removeEventListener('focus', read);
    };
  }, []);

  const unknownReason = server !== null && !KNOWN_REASONS.has(server.reason);
  const locked = zdr || unknownReason || server?.reason === 'agent_unsupported' || server?.reason === 'org_disabled';
  const on = !locked && settings.computerControlEnabled === true;
  const os = status?.os || host.computerOs() || 'darwin';
  const pc = os === 'win32';
  const shortcutChoices = status?.shortcutChoices?.length ? status.shortcutChoices : TALK_SHORTCUT_CHOICES;
  const shortcut = status?.shortcut || shortcutChoices[0];
  const asks = Array.isArray(status?.asks) ? status.asks : PERMISSIONS;
  // Voice is the server's word alone (/computer/status voice_available).
  const voiceAvailable = server?.voice_available === true;

  let switchHelp = t('settings.switchHelp', { shortcut: shortcutLabel(shortcut, os), agent: agentLabel });
  if (zdr) switchHelp = zdrUnknown ? t('settings.zdrUnknown') : t('settings.zdr');
  else if (unknownReason) switchHelp = t('settings.unavailable');
  else if (server?.reason === 'agent_unsupported') switchHelp = t(pc ? 'settings.agentUnsupportedPc' : 'settings.agentUnsupported');
  else if (server?.reason === 'org_disabled') switchHelp = t('settings.orgDisabled');
  else if (server === null && status !== null && status.reason === 'not_supported_by_server') switchHelp = t('settings.notOnServer');

  let helperNote = null;
  if (on && status?.helper === 'crashed') helperNote = t('settings.helperCrashed');
  else if (on && status?.helper === 'missing') helperNote = t(pc ? 'settings.helperMissingPc' : 'settings.helperMissing');

  const decider = server?.decisions_model === 'own' || server?.decisions_model === 'mindshub' ? server.decisions_model : 'none';

  const openPane = async (kind) => {
    try {
      // Asking first puts the app on the pane's list; the pane is where the person allows it.
      if (kind !== 'input' && !status?.permissions?.[kind]) await host.computerControl.requestPermission(kind);
      await host.computerControl.openPrivacy(kind);
    } catch { /* the pane is still reachable from System Settings */ }
  };

  const changeShortcut = async (value) => {
    try {
      setStatus(await host.computerControl.setShortcut(value));
    } catch { /* keeps the shortcut it had */ }
  };

  return (
    <SettingsGroup title={t('settings.title')}>
      <Section
        title={(
          <>
            {t(pc ? 'settings.switchTitlePc' : 'settings.switchTitle')}
            <Badge variant="accent" size="xs" className="ml-2 align-middle uppercase tracking-[0.04em]">{t('settings.beta')}</Badge>
          </>
        )}
        subtitle={switchHelp}
        notice={helperNote && <span className="text-sm text-ink-2">{helperNote}</span>}
      >
        <Switch
          checked={on}
          disabled={locked}
          onCheckedChange={(value) => setSetting('computerControlEnabled', value)}
          aria-label={t(pc ? 'settings.switchTitlePc' : 'settings.switchTitle')}
        />
      </Section>
      {on && (
        <>
          <div className="pb-1" data-testid="computer-ask-before">
            <h3 className="m-0 pb-1 text-sm font-medium text-ink">{t('settings.askBeforeTitle')}</h3>
            <p className="m-0 pb-1 text-sm text-ink-3">{t('settings.askBeforeHelp', { agent: agentLabel })}</p>
          </div>
          {ASK_CATEGORIES.map(({ id }) => (
            <Section key={id} title={t(ASK_LABELS[id])}>
              <Switch
                checked={askBefore[id]}
                onCheckedChange={(value) => setAskBefore(id, value)}
                aria-label={t(ASK_LABELS[id])}
              />
            </Section>
          ))}
          {asks.map((kind) => {
            const granted = status?.permissions?.[kind] === true;
            return (
              <Section key={kind} title={t(`settings.permission.${kind}`)} subtitle={t(`settings.permission.${kind}Help`)}>
                <span className="inline-flex items-center gap-2">
                  <Badge variant={granted ? 'success' : 'warning'} size="xs">{granted ? t('settings.granted') : t('settings.notGranted')}</Badge>
                  <Button size="sm" variant="subtle" onClick={() => void openPane(kind)}>{t(pc ? 'settings.openWindowsSettings' : 'settings.openSystemSettings')}</Button>
                </span>
              </Section>
            );
          })}
          {/* Esc twice and taking over need the helper's input tap; without it the agent doesn't act. */}
          <Section title={t('settings.stopControls')} subtitle={t('settings.stopControlsHelp', { agent: agentLabel })}>
            <span className="inline-flex items-center gap-2">
              <Badge variant={status?.stopControls ? 'success' : 'warning'} size="xs">{status?.stopControls ? t('settings.ready') : t('settings.notReady')}</Badge>
              {!status?.stopControls && asks.includes('accessibility') && (
                <Button size="sm" variant="subtle" onClick={() => void openPane('input')}>{t('settings.openSystemSettings')}</Button>
              )}
            </span>
          </Section>
          {asks.includes('screen') && <p className="m-0 pb-3 text-sm text-ink-3">{t('settings.reopenNote', { product: productName(STOCK_PRODUCT_NAME) })}</p>}
          {/* Windows keeps a normal app away from one running as administrator (UIPI). */}
          {pc && <p className="m-0 pb-3 text-sm text-ink-3">{t('settings.adminNote')}</p>}
          <Section title={t('settings.shortcutTitle')} subtitle={t('settings.shortcutHelp')}>
            <Select
              value={shortcut}
              onValueChange={(value) => void changeShortcut(value)}
              options={shortcutChoices.map((value) => ({ value, label: shortcutLabel(value, os) }))}
              ariaLabel={t('settings.shortcutTitle')}
              size="sm"
              minWidth={140}
            />
          </Section>
          {/* ⌃Space is also macOS's "previous input source" shortcut, and Windows' input-language switch. */}
          {shortcut === 'ctrl+space' && <p className="m-0 pb-3 text-sm text-ink-3">{t(pc ? 'settings.shortcutConflictPc' : 'settings.shortcutConflict')}</p>}
          {!voiceAvailable && <p className="m-0 pb-3 text-sm text-ink-2">{t('settings.voiceUnavailable')}</p>}
        </>
      )}
      <div className="pb-3">
        <h3 className="m-0 pb-1 text-sm font-medium text-ink">{t('settings.disclosureTitle')}</h3>
        <ul className="m-0 pl-4 text-sm text-ink-3 flex flex-col gap-1">
          <li>{t('settings.disclosureScreen', { provider: providerName || t('settings.yourProvider') })}</li>
          <li>{t('settings.disclosureMasked')}</li>
          <li>{t('settings.disclosureVoice')}</li>
          <li>{t('settings.disclosureSafety', { decider })}</li>
        </ul>
      </div>
    </SettingsGroup>
  );
}
