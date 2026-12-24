import { useCallback, useEffect, useRef, useState } from 'react';
import { Section, SettingsGroup } from './settingsLayout';
import { Switch } from '../../components/ui/Switch';
import Select from '../../components/ui/Select';
import Button from '../../components/ui/Button';
import Badge from '../../components/ui/Badge';
import Spinner from '../../components/ui/Spinner';
import Ico from '../../components/Icons';
import { fetchComputerStatus } from '../../api';
import { host } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { TALK_SHORTCUT_CHOICES } from '../../../../shared/computer-contract';
import { STOCK_PRODUCT_NAME } from '../../../../shared/product-name';
import { productName } from '../../../lib/deploymentBrand';

const HELPER_BUILD_COMMAND = 'swift build -c release --product CoworkComputerHelper --package-path native/computer-helper';
const WINDOWS_HELPER_BUILD_COMMAND = 'bash scripts/build-computer-helper-windows.sh x64';
import { setAskBefore, useAskBefore } from '../../lib/voice/computerAskPrefs';
import { setAskAntonScreen, setShowOrb, useAskAntonScreen, useShowOrb } from '../../lib/voice/computerSwitches';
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
   Settings. The state is read the moment the switch turns on, before Save
   (main reads macOS's answer itself until the helper runs), shows "Checking…"
   until then, never a yellow flash, and is read again when the window comes
   back (from System Settings), every 2 s while a row isn't ready, and on the
   row's own "Check again". Then the note that macOS may want the app reopened after Screen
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
/** How often a row that isn't ready is read again while the section shows. */
export const RECHECK_MS = 2_000;
/* A re-check's spinner shows at least this long, so a quick answer still reads as checked. */
const RECHECK_SPIN_MS = 600;

/* What acting needs, so what the re-reads wait for: the microphone is the call's, asked by the call. */
const NEEDED = ['screen', 'accessibility'];
/** How many 2 s re-reads before it stops polling (Check again and coming back to the window still read). */
export const RECHECK_TRIES = 15;

/** Whether every row acting needs is ready: Screen Recording, Accessibility and the stop
    controls. Unknown (not read yet) is not. */
export function allReady(status) {
  return !!status && NEEDED.every((kind) => status.permissions?.[kind] === true) && status.stopControls === true;
}

/* The server's reasons this build knows. Any other one keeps the switch off
   and locked with one general line, as main keeps the feature off for it. */
const KNOWN_REASONS = new Set([null, undefined, 'not_desktop', 'not_registered', 'disabled', 'zdr_restricted', 'agent_unsupported', 'org_disabled', 'unsupported_platform', 'agent_unsupported_platform']);
/* Reasons that keep the switch off and locked: nothing the person can switch on here. */
const LOCKING_REASONS = new Set(['agent_unsupported', 'org_disabled', 'unsupported_platform', 'agent_unsupported_platform']);

/* The refresh slot: the size of the app's xxs icon button, so the hover tint is its hit area. */
const SLOT = 'inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center';

/* One row's state: "Checking…" (neutral) until the first read, then allowed
   (green) or not (yellow, with a small "Check again" that reads every row).
   A column of its own, at least as wide on every row as the longest pill in any
   language with the refresh slot (kept even when there is nothing in it), so
   "Open System Settings" lines up; the slot stays beside the pill. */
export function PermissionState({ pending, ok, okLabel, notLabel, rechecking, onCheckAgain }) {
  const { t } = useTranslation('computer');
  let pill = <Badge variant="warning" size="xs">{notLabel}</Badge>;
  if (pending) pill = <Badge variant="default" size="xs">{t('settings.checking')}</Badge>;
  else if (ok) pill = <Badge variant="success" size="xs">{okLabel}</Badge>;
  let slot = <span className={SLOT} aria-hidden="true" />;
  // While it reads, the spinner in the idle icon's muted ink at full strength; nothing to press.
  if (!pending && !ok && rechecking) {
    slot = <span className={`${SLOT} text-ink-3`} role="status" aria-label={t('settings.checking')}><Spinner /></span>;
  } else if (!pending && !ok) {
    // The app's quiet icon button (as the other sections' refresh), muted like "Open System Settings".
    slot = (
      <Button icon size="xxs" variant="subtle" onClick={onCheckAgain} aria-label={t('settings.checkAgain')} title={t('settings.checkAgain')}>
        {Ico.refresh(12)}
      </Button>
    );
  }
  return (
    <span className="inline-flex min-w-[8rem] items-center gap-1" data-testid="permission-state">
      {pill}
      {slot}
    </span>
  );
}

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
  const [rechecking, setRechecking] = useState(false);
  const askBefore = useAskBefore();
  const showOrb = useShowOrb();
  const askAntonScreen = useAskAntonScreen();

  // This Mac's permissions, read again (main answers from macOS, or from the running helper).
  const readDesktop = useCallback(async () => {
    const desktop = await host.computerControl.getStatus().catch(() => null);
    if (desktop) setStatus(desktop);
    return desktop;
  }, []);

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
  const locked = zdr || unknownReason || LOCKING_REASONS.has(server?.reason);
  const on = !locked && settings.computerControlEnabled === true;
  const os = status?.os || host.computerOs() || 'darwin';
  const pc = os === 'win32';
  const shortcutChoices = status?.shortcutChoices?.length ? status.shortcutChoices : TALK_SHORTCUT_CHOICES;
  const shortcut = status?.shortcut || shortcutChoices[0];
  const asks = Array.isArray(status?.asks) ? status.asks : PERMISSIONS;
  const ready = allReady(status);

  // While a row isn't ready and the section shows: read again every 2 s, until all are, it closes,
  // or RECHECK_TRIES reads went by (each one runs the helper's probe; Check again still reads).
  useEffect(() => {
    if (!on || ready) return undefined;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (tries > RECHECK_TRIES) { clearInterval(timer); return; }
      if (document.visibilityState !== 'hidden') void readDesktop();
    }, RECHECK_MS);
    return () => clearInterval(timer);
  }, [on, ready, readDesktop]);

  const turn = (value) => {
    setSetting('computerControlEnabled', value);
    // Read at once, not after Save: permissions already allowed show as allowed.
    if (value) void readDesktop();
  };

  // Whether the section still shows: a re-check that ends after it closed changes nothing.
  const shownRef = useRef(true);
  useEffect(() => {
    shownRef.current = true;
    return () => { shownRef.current = false; };
  }, []);
  const checkAgain = async () => {
    setRechecking(true);
    await Promise.all([readDesktop(), new Promise((resolve) => { setTimeout(resolve, RECHECK_SPIN_MS); })]);
    if (shownRef.current) setRechecking(false);
  };
  // Voice is the server's word alone (/computer/status voice_available).
  const voiceAvailable = server?.voice_available === true;

  let switchHelp = t('settings.switchHelp', { shortcut: shortcutLabel(shortcut, os), agent: agentLabel });
  if (zdr) switchHelp = zdrUnknown ? t('settings.zdrUnknown') : t('settings.zdr');
  else if (unknownReason) switchHelp = t('settings.unavailable');
  else if (server?.reason === 'agent_unsupported') switchHelp = t(pc ? 'settings.agentUnsupportedPc' : 'settings.agentUnsupported');
  else if (server?.reason === 'unsupported_platform') switchHelp = t('settings.unsupportedPlatform');
  else if (server?.reason === 'agent_unsupported_platform') switchHelp = t('settings.agentUnsupportedPlatform');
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
          onCheckedChange={turn}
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
          <Section title={t('settings.showOrbTitle')} subtitle={t('settings.showOrbHelp', { agent: agentLabel })}>
            <Switch checked={showOrb} onCheckedChange={setShowOrb} aria-label={t('settings.showOrbTitle')} />
          </Section>
          <Section title={t('settings.askAntonScreenTitle', { agent: agentLabel })} subtitle={t('settings.askAntonScreenHelp', { agent: agentLabel })}>
            <Switch checked={askAntonScreen} onCheckedChange={setAskAntonScreen} aria-label={t('settings.askAntonScreenTitle', { agent: agentLabel })} />
          </Section>
          {asks.map((kind) => {
            const granted = status?.permissions?.[kind] === true;
            return (
              <Section key={kind} title={t(`settings.permission.${kind}`)} subtitle={t(`settings.permission.${kind}Help`)}>
                <span className="inline-flex items-center gap-2">
                  <PermissionState
                    pending={status === null}
                    ok={granted}
                    okLabel={t('settings.granted')}
                    notLabel={t('settings.notGranted')}
                    rechecking={rechecking}
                    onCheckAgain={() => void checkAgain()}
                  />
                  {status !== null && !granted && <Button size="sm" variant="subtle" onClick={() => void openPane(kind)}>{t(pc ? 'settings.openWindowsSettings' : 'settings.openSystemSettings')}</Button>}
                </span>
              </Section>
            );
          })}
          {/* Esc twice and taking over need the helper's input tap; without it the agent doesn't act. */}
          <Section title={t('settings.stopControls')} subtitle={t('settings.stopControlsHelp', { agent: agentLabel })}>
            <span className="inline-flex items-center gap-2">
              <PermissionState
                pending={status === null}
                ok={status?.stopControls === true}
                okLabel={t('settings.ready')}
                notLabel={t('settings.notReady')}
                rechecking={rechecking}
                onCheckAgain={() => void checkAgain()}
              />
              {status !== null && !status.stopControls && asks.includes('accessibility') && (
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
