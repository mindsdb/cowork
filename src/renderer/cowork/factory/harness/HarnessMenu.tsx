import { useEffect, useId, useRef, type RefObject } from 'react';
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

function HarnessRows<Path extends HarnessPath>({ options, value, onChange }: Pick<HarnessMenuProps<Path>, 'value' | 'onChange'> & {
  options: ReturnType<typeof harnessOptions<Path>>;
}) {
  const { t } = useTranslation('factory');
  const versions = useCliVersions();
  const id = useId();
  return <Menu.RadioGroup value={value} onValueChange={(path: Path) => onChange(path)}>
    {options.map(row => {
      const description = id + '-' + row.path;
      const claude = row.path === 'claudeOwn' || row.path === 'claudeMindsHub';
      let missing: string | undefined;
      if (claude && versions?.claude.kind === 'not_installed') missing = t('launch.checks.cli_missing');
      if (row.path === 'codexOwn' && versions?.codex.kind === 'not_installed') missing = t('harnessMenu.codexMissing');
      const label = t(row.label);
      /* A row shows its name and who pays. Its help, and a missing CLI, are
         its tooltip, and a screen reader reads them as its description. */
      const help = missing ? t(row.help) + '\n' + missing : t(row.help);
      return <Menu.RadioItem key={row.path} value={row.path} closeOnClick
        className="harness-menu__row" label={label} aria-label={label} title={help}
        aria-describedby={description + '-payer ' + description}>
        <span className="harness-menu__line">
          <span>{label}</span>
          <span className="harness-menu__payer" id={description + '-payer'}>{t(row.payer)}</span>
        </span>
        <span id={description} className="sr-only">{help}</span>
      </Menu.RadioItem>;
    })}
  </Menu.RadioGroup>;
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
