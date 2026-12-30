import { useEffect, useId, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactElement, type RefObject } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import type { HarnessSignInState, PersonalHarness } from '../../../../shared/factory-cli';
import { host } from '../../../platform/host';
import { StatusDot } from '../../components/collection/StatusDot';
import { useHarnessAccountSignIn } from '../account/HarnessAccountSignIn';
import { Menu, MenuPlainItem, MenuRadioGroup, MenuRadioItem } from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import { cn } from '../../lib/cn';
import { dialogOwnsFactoryKeys } from '../keys/factoryKeys';
import { useCliVersions } from '../useCliVersions';
import { harnessOptions, type HarnessAvailability, type HarnessPath } from './harnessOptions';
import './harness-menu.css';

/* The harness menu's own box, over the shared popup's: a border, 12px
   corners and 6px padding on the raised surface. It opens and closes with no
   motion; the important utility beats the shared one in any stylesheet order. */
const POPUP_CLASSES = 'p-[6px] border border-solid border-line-2 rounded-[12px] bg-[var(--surface-raised)] text-ink text-start !animate-none';

/** How a harness row shows its help: as the row's tooltip, which opens on
 * hover and on keyboard focus, in Factory's menus, or as a line under the
 * row's name in Cowork chat's, with a missing CLI's note as the row's title. */
type HarnessHelp = 'tooltip' | 'line';

interface HarnessMenuProps<Path extends HarnessPath> {
  availability: HarnessAvailability<Path>;
  agent: string;
  value: Path | null;
  onChange: (path: Path) => void;
  /** Factory's live picker offers sign-in. Cowork chat uses the same rows without it. */
  showSignIn?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  /** For a narrow composer: the trigger stays on one line. */
  compact?: boolean;
  /** In a chat composer's toolbar: the open trigger takes the shared menu's
   * fill, as the effort pick beside it does. */
  inComposer?: boolean;
  /** Cowork chat shows the "Agents" word and the plain harness name. Factory
   * hides the word, keeps it in the accessible name, and names whose sign-in
   * runs the harness. */
  agentsLabel?: 'visible' | 'hidden';
  /** Factory's rows show their help as tooltips, and Cowork chat's as a line. */
  help?: HarnessHelp;
  /** Settings uses a row-sized trigger and anchors the menu to the button. */
  rowLabel?: string;
  /** A Settings link brought the user to this row. */
  focusOnMount?: boolean;
  /** Cowork chat puts its picker outside the frame, in the same wrapper. */
  composerWrapper?: RefObject<HTMLElement | null>;
}

/** A harness row as the menu and the panel draw it: its name, who pays, its
 * help, and the note of a CLI this laptop is missing, or null. */
interface HarnessRow<Path extends HarnessPath> {
  path: Path;
  label: string;
  payer: string;
  help: string;
  missing: string | null;
}

/* The rows for `options`, with each missing CLI as this mount reads it. */
function useHarnessRows<Path extends HarnessPath>(options: ReturnType<typeof harnessOptions<Path>>): HarnessRow<Path>[] {
  const { t } = useTranslation('factory');
  const versions = useCliVersions();
  return options.map(row => {
    const claude = row.path === 'claudeOwn' || row.path === 'claudeMindsHub';
    let missing: string | null = null;
    if (claude && versions?.claude.kind === 'not_installed') missing = t('launch.checks.cli_missing');
    if (row.path === 'codexOwn' && versions?.codex.kind === 'not_installed') missing = t('harnessMenu.codexMissing');
    return { path: row.path, label: t(row.label), payer: t(row.payer), help: t(row.help), missing };
  });
}

/* A row's tooltip and description: its help, then a missing CLI's note on a
   line of its own. */
function tipText(row: HarnessRow<HarnessPath>): string {
  return row.missing ? row.help + '\n' + row.missing : row.help;
}

/* A row's own props in either picker, and its words: the name and who pays
   on one line, then the help. As a tooltip, the help describes the row from
   a hidden copy. As a line, it shows, and a missing CLI's note is the row's
   title and the end of its description. */
function rowProps<Path extends HarnessPath>(row: HarnessRow<Path>, id: string, help: HarnessHelp, status?: ReactElement) {
  const line = <span className="harness-menu__line">
    <span>{row.label}</span>
    {status && <span id={id + '-status'} className="harness-menu__status">{status}</span>}
    <span className="harness-menu__payer" id={id + '-payer'}>{row.payer}</span>
  </span>;
  return {
    className: 'harness-menu__row', 'aria-label': row.label, 'aria-describedby': id + '-payer ' + id + (status ? ' ' + id + '-status' : ''),
    ...(help === 'line' && row.missing && { title: row.missing }),
    children: help === 'tooltip' ? <>{line}<span id={id} hidden>{tipText(row)}</span></> : <>
      {line}
      <span id={id} className="harness-menu__details">
        <span>{row.help}</span>
        {row.missing && <span className="sr-only">{row.missing}</span>}
      </span>
    </>,
  };
}

/* The row's help as its tooltip, beside the row. */
function RowTip({ row, children }: { row: HarnessRow<HarnessPath>; children: ReactElement }) {
  return <Tooltip content={tipText(row)} side="right" className="harness-menu__tip">{children}</Tooltip>;
}

const statusKeys = {
  signed_in: 'harnessMenu.signedIn',
  signed_out: 'harnessMenu.signedOut',
  unknown: 'harnessMenu.cannotCheck',
  checking: 'harnessMenu.checking',
} as const;

/* A personal row mounts when its popup opens. A read started by an earlier
   opening cannot replace this row's answer, even if the old CLI finishes last. */
function usePersonalStatus(path: PersonalHarness | null, revision: number) {
  const [answer, setAnswer] = useState<{ path: PersonalHarness; revision: number; state: HarnessSignInState } | null>(null);
  const bridge = host.factoryHealth;
  useEffect(() => {
    if (!path || !bridge?.personalSignInStatus) return;
    let current = true;
    const finish = (state: HarnessSignInState) => {
      if (current) setAnswer({ path, revision, state });
    };
    bridge.personalSignInStatus(path).then(
      result => finish(result === 'signed_in' || result === 'signed_out' ? result : 'unknown'),
      () => finish('unknown'),
    );
    return () => { current = false; };
  }, [bridge, path, revision]);
  if (!path || !bridge?.personalSignInStatus) return 'unknown';
  return answer?.revision === revision && answer.path === path ? answer.state : 'checking';
}

type HostedSignIn = ReturnType<typeof useHarnessAccountSignIn>;

/* A row's sign-in while its picker is open: its state as the row says it, and
   the Sign in that only a confirmed signed-out row offers. */
function useRowSignIn(row: HarnessRow<HarnessPath>, account: HostedSignIn) {
  const { t } = useTranslation('factory');
  const personal = row.path === 'claudeOwn' || row.path === 'codexOwn' ? row.path : null;
  const [revision, setRevision] = useState(0);
  const personalStatus = usePersonalStatus(personal, revision);
  const state = personal ? personalStatus : row.path === 'anton' ? account.anton : account.mindsHub;
  const [attempt, setAttempt] = useState<'idle' | 'opening' | 'failed'>('idle');
  async function signIn() {
    setAttempt('opening');
    try {
      if (personal) {
        const completed = await host.factoryHealth?.openPersonalSignIn?.(personal);
        setAttempt(completed ? 'idle' : 'failed');
        setRevision(current => current + 1);
      } else {
        await account.signIn();
        setAttempt('idle');
      }
    } catch {
      setAttempt('failed');
    }
  }
  return {
    status: <StatusDot tone={state === 'signed_in' ? 'success' : 'muted'}>{t(statusKeys[state])}</StatusDot>,
    button: state === 'signed_out' ? {
      className: 'harness-menu__signin', disabled: attempt === 'opening',
      'aria-label': t('harnessMenu.signInTo', { harness: row.label }), onClick: () => void signIn(), children: t('harnessMenu.signIn'),
    } : null,
    error: attempt === 'failed' && state !== 'signed_in'
      ? <div role="alert" className="harness-menu__error">{t('harnessMenu.signInFailed')}</div> : null,
  };
}

function FactoryHarnessRow({ row, account }: { row: HarnessRow<HarnessPath>; account: HostedSignIn }) {
  const id = useId();
  const { status, button, error } = useRowSignIn(row, account);
  return <>
    <div className="harness-menu__choice">
      <RowTip row={row}>
        <MenuRadioItem value={row.path} closeOnClick label={row.label} {...rowProps(row, id, 'tooltip', status)} />
      </RowTip>
      {button && <MenuPlainItem closeOnClick={false} {...button} />}
    </div>
    {error}
  </>;
}

function FactoryHarnessRows({ rows }: { rows: HarnessRow<HarnessPath>[] }) {
  const account = useHarnessAccountSignIn();
  return rows.map(row => <FactoryHarnessRow key={row.path} row={row} account={account} />);
}

function HarnessRows<Path extends HarnessPath>({ options, value, onChange, help, showSignIn }: Pick<HarnessMenuProps<Path>, 'value' | 'onChange' | 'showSignIn'> & {
  options: ReturnType<typeof harnessOptions<Path>>;
  help: HarnessHelp;
}) {
  const rows = useHarnessRows(options);
  const id = useId();
  return <MenuRadioGroup value={value} onValueChange={(path: Path) => onChange(path)}>
    {showSignIn ? <FactoryHarnessRows rows={rows} /> : rows.map(row => {
      const item = <MenuRadioItem key={row.path} value={row.path} closeOnClick label={row.label}
        {...rowProps(row, id + '-' + row.path, help)} />;
      return help === 'tooltip' ? <RowTip key={row.path} row={row}>{item}</RowTip> : item;
    })}
  </MenuRadioGroup>;
}

/* A panel's row: the radio, and beside it the Sign in a signed-out row
   offers, which picks nothing. */
function HarnessPanelRow({ row, account, checked, ...radio }: {
  row: HarnessRow<HarnessPath>;
  account: HostedSignIn;
  checked: boolean;
} & Pick<ComponentProps<'button'>, 'tabIndex' | 'disabled' | 'onClick' | 'onKeyDown'>) {
  const id = useId();
  const { status, button, error } = useRowSignIn(row, account);
  return <>
    <div className="harness-menu__choice">
      <RowTip row={row}>
        <button type="button" role="radio" aria-checked={checked} data-checked={checked ? '' : undefined} {...radio} {...rowProps(row, id, 'tooltip', status)} />
      </RowTip>
      {button && <button type="button" {...button} />}
    </div>
    {error}
  </>;
}

/** The harness rows in a panel rather than a menu, as the hand-off's picks
 * panel draws them: "Who runs …", then the same rows as radios, each with
 * its sign-in state under its name and its help as its tooltip. As in any
 * radio group, the arrow keys move to the next or the previous row and pick
 * it, Home and End to the first or the last, and a click picks a row. Tab
 * reaches a signed-out row's Sign in. */
export function HarnessPanel<Path extends HarnessPath>({ availability, agent, value, onChange, disabled }:
  Pick<HarnessMenuProps<Path>, 'availability' | 'agent' | 'value' | 'onChange' | 'disabled'>) {
  const { t } = useTranslation('factory');
  const heading = useId();
  const group = useRef<HTMLDivElement>(null);
  const account = useHarnessAccountSignIn();
  const rows = useHarnessRows(harnessOptions(availability));
  const tabStop = rows.some(row => row.path === value) ? value : rows[0]?.path;
  function move(event: KeyboardEvent<HTMLButtonElement>, at: number) {
    const keys: Record<string, number> = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: rows.length - 1 };
    const next = keys[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const to = (next + rows.length) % rows.length;
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[to]?.focus();
    onChange(rows[to].path);
  }
  return <div className="harness-panel">
    <div className="harness-menu__heading" id={heading}>{t('harnessMenu.whoRuns', { agent })}</div>
    <div ref={group} className="harness-panel__rows" role="radiogroup" aria-labelledby={heading}>
      {rows.map((row, at) => <HarnessPanelRow key={row.path} row={row} account={account} checked={row.path === value}
        tabIndex={row.path === tabStop ? 0 : -1} disabled={disabled}
        onClick={() => onChange(row.path)} onKeyDown={event => move(event, at)} />)}
    </div>
  </div>;
}

export function HarnessMenu<Path extends HarnessPath>({ availability, agent, value, onChange, onOpenChange, disabled, compact = false, inComposer = false,
  showSignIn = true, agentsLabel = 'hidden', help = 'tooltip', composerWrapper, rowLabel, focusOnMount = false }: HarnessMenuProps<Path>) {
  const { t } = useTranslation('factory');
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = trigger.current;
    if (!focusOnMount || !button || button.disabled) return;
    button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    button.focus({ preventScroll: true });
  }, [focusOnMount]);
  const [open, setOpen] = useState(false);
  const [focusToTerminal, setFocusToTerminal] = useState(false);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next) setFocusToTerminal(false);
    onOpenChange?.(next);
  };
  /* Off a Mac, Sign in runs in a tab of the Terminal panel. The menu closes
     as the panel shows that tab, and leaves focus to the tab's terminal,
     which takes it unless a dialog holds it. */
  const closeForTerminal = useRef(changeOpen);
  useEffect(() => { closeForTerminal.current = changeOpen; });
  useEffect(() => {
    if (!open) return undefined;
    return host.userTerminal?.onShowTab?.(() => {
      setFocusToTerminal(!dialogOwnsFactoryKeys(document.activeElement));
      closeForTerminal.current(false);
    });
  }, [open]);
  const heading = useId();
  const options = harnessOptions(availability);
  const selected = options.find(row => row.path === value);
  const frame = () => rowLabel ? trigger.current : composerWrapper?.current?.querySelector('.composer-frame') ?? trigger.current?.closest('.composer-frame') ?? null;
  return <Menu
    trigger={<button ref={trigger} type="button" className={'meta-pill harness-menu-trigger' + (compact ? ' whitespace-nowrap' : '')}
      disabled={disabled || options.length === 0}>
      {rowLabel ? <span>{rowLabel}</span> : <>
        <span className={agentsLabel === 'hidden' && selected ? 'sr-only' : undefined}>{t('composer.agents', { ns: 'chat' })}</span>{' '}
        {selected && <span>{t(agentsLabel === 'visible' ? selected.label : selected.triggerLabel)}</span>}
      </>}
      <ChevronDown size={12} aria-hidden />
    </button>}
    openTriggerFill={inComposer} open={open} onOpenChange={changeOpen} finalFocus={focusToTerminal ? false : undefined} aria-labelledby={heading}
    anchor={frame} align="start" sideOffset={8} width={rowLabel ? undefined : 'anchor'}
    collisionPadding={0} collisionAvoidance={{ side: 'flip', align: 'shift' }}
    popupClassName={cn(POPUP_CLASSES, rowLabel && 'min-w-0 work-picks-harness-menu')}>
    <div className="harness-menu__heading" id={heading}>{t('harnessMenu.whoRuns', { agent })}</div>
    <HarnessRows options={options} value={value} onChange={onChange} help={help} showSignIn={showSignIn} />
  </Menu>;
}
