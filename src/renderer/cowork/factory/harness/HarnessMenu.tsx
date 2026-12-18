import { useEffect, useId, useRef, type KeyboardEvent, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { useCliVersions } from '../useCliVersions';
import { harnessOptions, type HarnessAvailability, type HarnessPath } from './harnessOptions';
import './harness-menu.css';

interface HarnessMenuProps<Path extends HarnessPath> {
  availability: HarnessAvailability<Path>;
  agent: string;
  value: Path | null;
  onChange: (path: Path) => void;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  /** For a narrow composer: the trigger stays on one line. */
  compact?: boolean;
  /** Cowork chat shows the "Agents" word and the plain harness name. Factory
   * hides the word, keeps it in the accessible name, and names whose sign-in
   * runs the harness. */
  agentsLabel?: 'visible' | 'hidden';
  /** Settings uses a row-sized trigger and anchors the menu to the button. */
  rowLabel?: string;
  /** A Settings link brought the user to this row. */
  focusOnMount?: boolean;
  /** Cowork chat puts its picker outside the frame, in the same wrapper. */
  composerWrapper?: RefObject<HTMLElement | null>;
}

/** A harness row as the menu and the panel draw it: its name, who pays, and
 * its help, which is its tooltip and its description. A missing CLI's note
 * follows the help on its own line. */
interface HarnessRow<Path extends HarnessPath> {
  path: Path;
  label: string;
  payer: string;
  help: string;
}

/* The rows for `options`, with each missing CLI as this mount reads it. */
function useHarnessRows<Path extends HarnessPath>(options: ReturnType<typeof harnessOptions<Path>>): HarnessRow<Path>[] {
  const { t } = useTranslation('factory');
  const versions = useCliVersions();
  return options.map(row => {
    const claude = row.path === 'claudeOwn' || row.path === 'claudeMindsHub';
    let missing: string | undefined;
    if (claude && versions?.claude.kind === 'not_installed') missing = t('launch.checks.cli_missing');
    if (row.path === 'codexOwn' && versions?.codex.kind === 'not_installed') missing = t('harnessMenu.codexMissing');
    const help = t(row.help);
    return { path: row.path, label: t(row.label), payer: t(row.payer), help: missing ? help + '\n' + missing : help };
  });
}

/* A row's own props in either picker, and its words: the name and who pays
   on one line, and the help for a screen reader. */
function rowProps<Path extends HarnessPath>(row: HarnessRow<Path>, id: string) {
  return {
    className: 'harness-menu__row', 'aria-label': row.label, title: row.help, 'aria-describedby': id + '-payer ' + id,
    children: <>
      <span className="harness-menu__line">
        <span>{row.label}</span>
        <span className="harness-menu__payer" id={id + '-payer'}>{row.payer}</span>
      </span>
      <span id={id} className="sr-only">{row.help}</span>
    </>,
  };
}

function HarnessRows<Path extends HarnessPath>({ options, value, onChange }: Pick<HarnessMenuProps<Path>, 'value' | 'onChange'> & {
  options: ReturnType<typeof harnessOptions<Path>>;
}) {
  const rows = useHarnessRows(options);
  const id = useId();
  return <Menu.RadioGroup value={value} onValueChange={(path: Path) => onChange(path)}>
    {rows.map(row => <Menu.RadioItem key={row.path} value={row.path} closeOnClick label={row.label}
      {...rowProps(row, id + '-' + row.path)} />)}
  </Menu.RadioGroup>;
}

/** The harness rows in a panel rather than a menu, as the hand-off's picks
 * panel draws them: "Who runs …", then the same rows as radios. The arrow
 * keys, Home and End move focus through the rows as the menu's highlight
 * moves, and a click, Enter or Space picks one, so passing a row never
 * changes the pick. */
export function HarnessPanel<Path extends HarnessPath>({ availability, agent, value, onChange, disabled }:
  Pick<HarnessMenuProps<Path>, 'availability' | 'agent' | 'value' | 'onChange' | 'disabled'>) {
  const { t } = useTranslation('factory');
  const heading = useId();
  const id = useId();
  const rows = useHarnessRows(harnessOptions(availability));
  const tabStop = rows.some(row => row.path === value) ? value : rows[0]?.path;
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const radios = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    const at = radios.findIndex(radio => radio === document.activeElement);
    const keys: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: radios.length - 1 };
    const next = keys[event.key];
    if (next === undefined || radios.length === 0) return;
    event.preventDefault();
    radios[(next + radios.length) % radios.length].focus();
  }
  return <div className="harness-panel">
    <div className="harness-menu__heading" id={heading}>{t('harnessMenu.whoRuns', { agent })}</div>
    <div className="harness-panel__rows" role="radiogroup" aria-labelledby={heading} onKeyDown={move}>
      {rows.map(row => <button key={row.path} type="button" role="radio" aria-checked={row.path === value}
        data-checked={row.path === value ? '' : undefined} tabIndex={row.path === tabStop ? 0 : -1} disabled={disabled}
        onClick={() => onChange(row.path)} {...rowProps(row, id + '-' + row.path)} />)}
    </div>
  </div>;
}

export function HarnessMenu<Path extends HarnessPath>({ availability, agent, value, onChange, onOpenChange, disabled, compact = false,
  agentsLabel = 'hidden', composerWrapper, rowLabel, focusOnMount = false }: HarnessMenuProps<Path>) {
  const { t } = useTranslation('factory');
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = trigger.current;
    if (!focusOnMount || !button || button.disabled) return;
    button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    button.focus({ preventScroll: true });
  }, [focusOnMount]);
  const heading = useId();
  const options = harnessOptions(availability);
  const selected = options.find(row => row.path === value);
  const frame = () => rowLabel ? trigger.current : composerWrapper?.current?.querySelector('.composer-frame') ?? trigger.current?.closest('.composer-frame') ?? null;
  return <Menu.Root onOpenChange={onOpenChange}>
    <Menu.Trigger ref={trigger} type="button" className={'meta-pill harness-menu-trigger' + (compact ? ' whitespace-nowrap' : '')}
      disabled={disabled || options.length === 0}>
      {rowLabel ? <span>{rowLabel}</span> : <>
        <span className={agentsLabel === 'hidden' && selected ? 'sr-only' : undefined}>{t('composer.agents', { ns: 'chat' })}</span>{' '}
        {selected && <span>{t(agentsLabel === 'visible' ? selected.label : selected.triggerLabel)}</span>}
      </>}
      <ChevronDown size={12} aria-hidden />
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner anchor={frame} side="bottom" align="start" sideOffset={8} collisionPadding={0}
        collisionAvoidance={{ side: 'flip', align: 'shift' }} className={rowLabel ? 'harness-menu-positioner work-picks-harness-menu' : 'harness-menu-positioner'}>
        <Menu.Popup className="harness-menu" aria-labelledby={heading}>
          <div className="harness-menu__heading" id={heading}>{t('harnessMenu.whoRuns', { agent })}</div>
          <HarnessRows options={options} value={value} onChange={onChange} />
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>;
}
