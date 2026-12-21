import { useEffect, useId, useRef, type KeyboardEvent, type ReactElement, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Tooltip } from '../../components/ui/Tooltip';
import { useCliVersions } from '../useCliVersions';
import { harnessOptions, type HarnessAvailability, type HarnessPath } from './harnessOptions';
import './harness-menu.css';

/** How a harness row shows its help: as the row's tooltip, which opens on
 * hover and on keyboard focus, in Factory's menus, or as a line under the
 * row's name in Cowork chat's, with a missing CLI's note as the row's title. */
type HarnessHelp = 'tooltip' | 'line';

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
function rowProps<Path extends HarnessPath>(row: HarnessRow<Path>, id: string, help: HarnessHelp) {
  const line = <span className="harness-menu__line">
    <span>{row.label}</span>
    <span className="harness-menu__payer" id={id + '-payer'}>{row.payer}</span>
  </span>;
  return {
    className: 'harness-menu__row', 'aria-label': row.label, 'aria-describedby': id + '-payer ' + id,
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

function HarnessRows<Path extends HarnessPath>({ options, value, onChange, help }: Pick<HarnessMenuProps<Path>, 'value' | 'onChange'> & {
  options: ReturnType<typeof harnessOptions<Path>>;
  help: HarnessHelp;
}) {
  const rows = useHarnessRows(options);
  const id = useId();
  return <Menu.RadioGroup value={value} onValueChange={(path: Path) => onChange(path)}>
    {rows.map(row => {
      const item = <Menu.RadioItem key={row.path} value={row.path} closeOnClick label={row.label}
        {...rowProps(row, id + '-' + row.path, help)} />;
      return help === 'tooltip' ? <RowTip key={row.path} row={row}>{item}</RowTip> : item;
    })}
  </Menu.RadioGroup>;
}

/** The harness rows in a panel rather than a menu, as the hand-off's picks
 * panel draws them: "Who runs …", then the same rows as radios, each with
 * its help as its tooltip. As in any radio group, the arrow keys move to the
 * next or the previous row and pick it, Home and End to the first or the
 * last, and a click picks a row. */
export function HarnessPanel<Path extends HarnessPath>({ availability, agent, value, onChange, disabled }:
  Pick<HarnessMenuProps<Path>, 'availability' | 'agent' | 'value' | 'onChange' | 'disabled'>) {
  const { t } = useTranslation('factory');
  const heading = useId();
  const id = useId();
  const rows = useHarnessRows(harnessOptions(availability));
  const tabStop = rows.some(row => row.path === value) ? value : rows[0]?.path;
  function move(event: KeyboardEvent<HTMLButtonElement>, at: number) {
    const keys: Record<string, number> = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: rows.length - 1 };
    const next = keys[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const to = (next + rows.length) % rows.length;
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[to]?.focus();
    onChange(rows[to].path);
  }
  return <div className="harness-panel">
    <div className="harness-menu__heading" id={heading}>{t('harnessMenu.whoRuns', { agent })}</div>
    <div className="harness-panel__rows" role="radiogroup" aria-labelledby={heading}>
      {rows.map((row, at) => <RowTip key={row.path} row={row}>
        <button type="button" role="radio" aria-checked={row.path === value}
          data-checked={row.path === value ? '' : undefined} tabIndex={row.path === tabStop ? 0 : -1} disabled={disabled}
          onClick={() => onChange(row.path)} onKeyDown={event => move(event, at)} {...rowProps(row, id + '-' + row.path, 'tooltip')} />
      </RowTip>)}
    </div>
  </div>;
}

export function HarnessMenu<Path extends HarnessPath>({ availability, agent, value, onChange, onOpenChange, disabled, compact = false,
  agentsLabel = 'hidden', help = 'tooltip', composerWrapper, rowLabel, focusOnMount = false }: HarnessMenuProps<Path>) {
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
          <HarnessRows options={options} value={value} onChange={onChange} help={help} />
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>;
}
