/*
 * The model and the effort of a running Claude Code agent, as controls on its
 * info line (HostedAgentLine). Each opens a small menu that saves a pick at
 * once (useRunningPicks), says when it applies, and offers Restart now.
 */
import { useId, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Check, ChevronDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { effortLabel } from '../../code/reasoning';
import Button from '../../components/ui/Button';
import { Switch } from '../../components/ui/Switch';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import { claudeCodeModels, claudeEffortLevels, claudeMenuModelIds, supportedStartPick, type StartCatalog } from '../start/StartPicks';
import { modelName } from './agentPage';
import { PICKS_FAILURE_LINES, type RunningPicks } from './useRunningPicks';
import './info-line-picks.css';

/* The menus' values for a null model and a null effort. */
const DEFAULT = 'default';

function PickMenu({ label, name, shown, wide = false, picks, agentName, children }: {
  /* The menu's title, and the control's name with the pick it shows. */
  label: string; name: string; shown: string; wide?: boolean; picks: RunningPicks; agentName: string; children: ReactNode;
}) {
  const { t } = useTranslation('factory');
  const failure = picks.failure ? t('agent.chatView.composer.' + PICKS_FAILURE_LINES[picks.failure], { agent: agentName })
    : picks.restartFailed ? t('agent.picks.restartFailed', { agent: agentName }) : null;
  return <Popover.Root>
    <Popover.Trigger className="factory-line-picks__control" aria-label={name}>
      {shown}<ChevronDown size={11} aria-hidden />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side="bottom" align="start" sideOffset={6} alignOffset={-2} collisionPadding={12} style={{ zIndex: 90 }}>
        <Popover.Popup className={'factory-line-picks__menu' + (wide ? ' is-wide' : '')} aria-label={label}>
          <span className="factory-line-picks__title" aria-hidden>{label}</span>
          {children}
          {failure && <p role="alert" className="factory-line-picks__failure">{failure}</p>}
          <div className="factory-line-picks__foot">
            <span>{t('agent.picks.applies', { agent: agentName })}</span>
            {/* With no pick waiting, a restart would only cut the turn. */}
            <Button variant="link" title={t('agent.picks.restartNowTitle', { agent: agentName })}
              disabled={picks.runsOn === null || picks.restarting} onClick={() => void picks.restartNow()}>
              {t('agent.picks.restartNow')}
            </Button>
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

/* "Opus 5.5 · High · Ultracode", for the note that names what still runs. */
export function picksText(picks: { model?: string | null; effort?: string | null; ultracode?: boolean | null }, t: (key: string) => string): string {
  return [
    picks.model ? modelName(picks.model) : t('agent.defaultModel'),
    picks.effort ? effortLabel(picks.effort) : t('startBox.defaultEffort'),
    picks.ultracode ? t('startBox.ultracode') : null,
  ].filter(Boolean).join(' · ');
}

export function InfoLinePicks({ agentName, picks, models = [], modelMeta }: StartCatalog & { agentName: string; picks: RunningPicks }) {
  const { t } = useTranslation('factory');
  const ultracodeId = useId();
  const { pick, saving } = picks;
  const change = (next: typeof pick) => { void picks.change(supportedStartPick(next, modelMeta, picks.flexibleUltracode, 'running')); };
  const names = claudeCodeModels(models, modelMeta);
  const nameOf = (id: string) => names.get(id) ?? modelName(id);
  const offered = claudeMenuModelIds(models, modelMeta);
  /* The agent's own model stays in the list where the catalog dropped it. */
  const modelIds = pick.model === null ? [DEFAULT, ...offered] : offered.includes(pick.model) ? offered : [pick.model, ...offered];
  const modelShown = pick.model ? nameOf(pick.model) : t('agent.defaultModel');
  const levels: readonly string[] = claudeEffortLevels(pick.model, modelMeta);
  const effortShown = (pick.effort ? effortLabel(pick.effort) : t('startBox.defaultEffort')) + (pick.ultracode ? ' · ' + t('startBox.ultracode') : '');
  /* Ultracode rides on an effort, so Default effort leaves the switch on
     offer and the save says what is missing. */
  const mayUltracode = pick.ultracode || levels.includes('xhigh') && (picks.flexibleUltracode || pick.effort === 'xhigh');
  return <>
    <PickMenu label={t('agent.picks.model', { agent: agentName })} name={t('agent.picks.modelNow', { agent: agentName, value: modelShown })}
      shown={modelShown} picks={picks} agentName={agentName}>
      <RadioGroup className="factory-line-picks__models" aria-label={t('startBox.model')} value={pick.model ?? DEFAULT} disabled={saving}
        onValueChange={(value) => { if (typeof value === 'string') change({ ...pick, model: value === DEFAULT ? null : value }); }}>
        {modelIds.map(id => <Radio.Root key={id} value={id} className="factory-line-picks__model">
          {id === DEFAULT ? t('startBox.defaultModel') : nameOf(id)}
          <Radio.Indicator className="factory-line-picks__check"><Check size={13} aria-hidden /></Radio.Indicator>
        </Radio.Root>)}
      </RadioGroup>
      <p className="factory-line-picks__note">{t('agent.picks.rereads', { agent: agentName })}</p>
    </PickMenu>
    <span aria-hidden>·</span>
    <PickMenu wide label={t('agent.picks.effort', { agent: agentName })} name={t('agent.picks.effortNow', { agent: agentName, value: effortShown })}
      shown={effortShown} picks={picks} agentName={agentName}>
      <ToggleGroup block itemPadding="4px 4px" aria-label={t('startBox.effort')} value={pick.effort ?? DEFAULT} disabled={saving}
        onValueChange={value => change({ ...pick, effort: value === DEFAULT ? null : value, ...(value === DEFAULT && { ultracode: false }) })}
        options={[{ value: DEFAULT, label: t('agent.picks.defaultEffort') }, ...levels.map(level => ({ value: level, label: effortLabel(level) }))]} />
      <div className="factory-line-picks__ultracode">
        <span id={ultracodeId}>{t('startBox.ultracode')}</span>
        <Switch size="sm" checked={pick.ultracode} disabled={saving || !mayUltracode} aria-labelledby={ultracodeId}
          onCheckedChange={ultracode => { void picks.change({ ...pick, ultracode }); }} />
      </div>
    </PickMenu>
  </>;
}
