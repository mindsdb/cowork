/*
 * A running Claude Code agent's harness, model and effort, as one control in
 * two places: on its info line (HostedAgentLine) and in its Chat's composer
 * (HostedAgentComposer). The page's one useRunningPicks gives both the same
 * picks. The model and the effort each open a small menu that saves a pick at
 * once, says when it applies, and offers Restart now while the agent runs.
 * While the agent takes no pick, or a save is on its way, both still show,
 * off, and PicksNote says why.
 */
import { useId, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ChevronDown, ChevronsUpDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { effortLabel } from '../../code/reasoning';
import ProviderIcon from '../../components/ProviderIcon';
import Button from '../../components/ui/Button';
import { Radio, RadioGroup } from '../../components/ui/RadioGroup';
import { Switch } from '../../components/ui/Switch';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import { claudeMenuModels, startEffortLevels, startHarnessPath, supportedStartPick, type StartCatalog } from '../start/StartPicks';
import { modelName } from './agentPage';
import { PICKS_FAILURE_LINES, type RunningPicks } from './useRunningPicks';
import './agent-picks.css';

type Place = 'line' | 'composer';

/* The menus' values for a null model and a null effort. */
const DEFAULT = 'default';

function PickMenu({ label, name, shown, icon, caret, wide = false, unlisted = false, place, picks, agentName, children }: {
  /* The menu's title, and the control's name with the pick it shows. */
  label: string; name: string; shown: string; icon?: ReactNode; caret: ReactNode; wide?: boolean;
  /* The menu has nothing to list. */
  unlisted?: boolean;
  place: Place; picks: RunningPicks; agentName: string; children: ReactNode;
}) {
  const { t } = useTranslation('factory');
  const [open, setOpen] = useState(false);
  const held = unlisted || picks.control !== 'on';
  /* A restart, or anything else that turns the control off, closes the menu
     for good, so nobody picks into it and it doesn't come back by itself. */
  if (held && open) setOpen(false);
  /* The trigger is never natively disabled, which would drop the keyboard's
     focus the moment a save starts. */
  const off = held || picks.saving;
  return <Popover.Root open={open && !held} onOpenChange={next => { if (!next || !off) setOpen(next); }}>
    <Popover.Trigger className="meta-pill factory-agent-picks__trigger" aria-label={name} aria-disabled={off || undefined} data-disabled={off ? '' : undefined}>
      {icon}<span title={shown}>{shown}</span>{caret}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side={place === 'line' ? 'bottom' : 'top'} align="start" sideOffset={6} alignOffset={-2} collisionPadding={12} style={{ zIndex: 90 }}>
        <Popover.Popup className={'factory-agent-picks__menu' + (wide ? ' is-wide' : '')} aria-label={label}>
          <span className="factory-agent-picks__title" aria-hidden>{label}</span>
          {/* Off without `disabled`, for the same reason. useRunningPicks takes no pick meanwhile. */}
          <div className="factory-agent-picks__choices" aria-busy={picks.saving}>{children}</div>
          {picks.failure && <p role="alert" className="factory-agent-picks__failure">{t(PICKS_FAILURE_LINES[picks.failure], { agent: agentName })}</p>}
          <div className="factory-agent-picks__foot">
            <span>{t(picks.running ? 'agent.picks.applies' : 'agent.chatView.composer.nextResume', { agent: agentName })}</span>
            {/* With no pick waiting, a restart would only cut the turn. */}
            {picks.running && <Button variant="link" title={t('agent.picks.restartNowTitle', { agent: agentName })}
              disabled={picks.runsOn === null} onClick={() => void picks.restartNow()}>
              {t('agent.picks.restartNow')}
            </Button>}
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

export function AgentPicks({ agentName, place, picks, models = [], modelMeta }: StartCatalog & { agentName: string; place: Place; picks: RunningPicks }) {
  const { t } = useTranslation('factory');
  const ultracodeId = useId();
  const { pick } = picks;
  const size = place === 'line' ? 12 : 14;
  const caretSize = place === 'line' ? 11 : 12;
  const change = (next: typeof pick) => { void picks.change(supportedStartPick(next, modelMeta, picks.flexibleUltracode, 'running')); };
  /* Neither the row nor the launch may say who pays, and the label never guesses. */
  const harness = t('harnessMenu.' + (pick.launch_mode ? startHarnessPath(pick) : 'claude'));
  const names = claudeMenuModels(pick, models, modelMeta);
  const nameOf = (id: string) => names.get(id) ?? modelName(id);
  const modelIds = pick.model === null ? [DEFAULT, ...names.keys()] : [...names.keys()];
  const modelShown = pick.model ? nameOf(pick.model) : t('startBox.defaultModel');
  const levels = startEffortLevels(pick, modelMeta);
  const effortShown = (pick.effort ? effortLabel(pick.effort) : t('startBox.defaultEffort')) + (pick.ultracode ? ' · ' + t('startBox.ultracode') : '');
  /* Ultracode rides on an effort, so Default effort leaves the switch on
     offer and the save says what is missing. */
  const mayUltracode = pick.ultracode || levels.includes('xhigh') && (picks.flexibleUltracode || pick.effort === 'xhigh');
  return <span className={'factory-agent-picks is-' + place}>
    {/* The label and the model keep to one line. The label shortens first. */}
    <span className="factory-agent-picks__lead">
      <span className="factory-agent-picks__harness" title={harness + '\n' + t('agent.picks.harnessFixed', { agent: agentName })}>{harness}</span>
      <PickMenu label={t('agent.picks.model', { agent: agentName })} name={t('agent.picks.modelNow', { agent: agentName, value: modelShown })}
        shown={modelShown} icon={<ProviderIcon maker="anthropic" size={size} />} caret={<ChevronsUpDown size={caretSize} aria-hidden />}
        place={place} picks={picks} agentName={agentName} unlisted={modelIds.length === 0}>
        <RadioGroup className="factory-agent-picks__models" aria-label={t('startBox.model')} value={pick.model ?? DEFAULT}
          onValueChange={value => change({ ...pick, model: value === DEFAULT ? null : value })}>
          {modelIds.map(id => <Radio key={id} value={id} indicator="check" className="factory-agent-picks__model">
            {id === DEFAULT ? t('startBox.defaultModel') : nameOf(id)}
          </Radio>)}
        </RadioGroup>
        <p className="factory-agent-picks__rereads">{t('agent.picks.rereads', { agent: agentName })}</p>
      </PickMenu>
    </span>
    <PickMenu wide label={t('agent.picks.effort', { agent: agentName })} name={t('agent.picks.effortNow', { agent: agentName, value: effortShown })}
      shown={effortShown} caret={<ChevronDown size={caretSize} aria-hidden />} place={place} picks={picks} agentName={agentName}>
      <ToggleGroup block itemPadding="4px 4px" aria-label={t('startBox.effort')} value={pick.effort ?? DEFAULT}
        onValueChange={value => change({ ...pick, effort: value === DEFAULT ? null : value, ...(value === DEFAULT && { ultracode: false }) })}
        options={[{ value: DEFAULT, label: t('agent.picks.defaultEffort') }, ...levels.map(level => ({ value: level, label: effortLabel(level) }))]} />
      <div className="factory-agent-picks__ultracode">
        <span id={ultracodeId}>{t('startBox.ultracode')}</span>
        <Switch size="sm" checked={pick.ultracode} disabled={!mayUltracode} aria-labelledby={ultracodeId}
          onCheckedChange={ultracode => { void picks.change({ ...pick, ultracode }); }} />
      </div>
    </PickMenu>
  </span>;
}
