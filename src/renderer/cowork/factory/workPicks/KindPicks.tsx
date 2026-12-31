import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { isServiceHarness, type FactoryStartPick, type FlowAgent, type WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { ConfirmModal } from '../../components/ConfirmModal';
import Button from '../../components/ui/Button';
import Menu from '../../components/ui/Menu';
import Select from '../../components/ui/Select';
import { HarnessMenu } from '../harness/HarnessMenu';
import { pathHarness } from '../harness/harnessOptions';
import { DEFAULT_START_PICK, keepClaudeAlias, StartPicks, useHarnessSwitch, type StartCatalog } from '../start/StartPicks';
import { saveKindPick, type KindPickFields, type KindPickRow } from './api';
import { availablePicks, storedPath, usePickWrite, type WriteGate } from './pickSettings';

export interface KindPicksProps extends StartCatalog {
  kind: WorkKind;
  /* The kind's first agent, whose start the picks set. */
  firstAgent: FlowAgent;
  row: KindPickRow | undefined;
  projectId: string | null;
  focusHarness: boolean;
  writes: WriteGate;
  /* A write of the page runs, or a change of harness here waits. */
  busy: boolean;
  onStored: (stored: KindPickRow) => void;
  /* Told while a change of harness waits for Codex's models, so the page
     holds its other writes until the pick lands. */
  onSwitching: (waiting: boolean) => void;
}

/* The harness, model and effort the kind's first stage starts on, and the
   mode its work items start in. */
export function KindPicks({ kind, firstAgent, row, projectId, focusHarness, writes, busy, onStored, onSwitching, ...catalog }: KindPicksProps) {
  const { t } = useTranslation('factory');
  const { availability, options } = availablePicks();
  const { error, run } = usePickWrite(projectId, writes);
  const agent = t('agents.' + firstAgent, { ns: 'factoryInbox' });
  const path = row && storedPath(row);
  const option = options.find(item => item.path === path);
  const familyLabel = row?.harness === 'claude_code' ? 'claude' : row?.harness === 'anton' ? 'anton' : 'codex';
  const service = isServiceHarness(option && pathHarness(option.path));
  const pick: FactoryStartPick | null = row && option ? {
    harness: pathHarness(option.path), launch_mode: row.launch_mode, model: row.model, effort: row.effort, ultracode: row.ultracode,
  } : null;
  function save(next: KindPickFields) {
    void run(async () => {
      const { harness, launch_mode, effort, ultracode, mode } = next;
      /* The menu can already have moved on from the release this row
         shows. A sign-in change can also display a different release. */
      const selected = row?.model_alias ? { ...row, model: row.model_alias } : row;
      const { model } = row ? keepClaudeAlias(selected, row, next) : next;
      onStored(await saveKindPick(kind, projectId, { harness, launch_mode, model, effort, ultracode, mode }));
    });
  }
  const harnessSwitch = useHarnessSwitch(row ?? DEFAULT_START_PICK, catalog, 'settings', ({ harness = 'claude_code', launch_mode, model, effort, ultracode }) => {
    if (row) save({ harness, launch_mode: harness === 'claude_code' ? launch_mode ?? 'own_login' : null, model, effort, ultracode, mode: row.mode });
  });
  const { waiting } = harnessSwitch;
  useEffect(() => {
    if (!waiting) return undefined;
    onSwitching(true);
    return () => onSwitching(false);
  }, [waiting, onSwitching]);
  const engineHint = row?.harness === 'codex_engine' ? t('workPicks.enginePriority') : undefined;
  return <section className="kind-card kind-picks" aria-label={t('kindPages.picks')}>
    <div>
      <h3>{t('kindPages.runsOn', { stage: agent })}</h3>
      {row ? <div className="work-picks-controls" aria-description={engineHint}>
        <HarnessMenu availability={availability} agent={agent} value={option?.path ?? null} disabled={busy}
          focusOnMount={focusHarness} rowLabel={t(option?.label ?? 'harnessMenu.' + (path ?? familyLabel))} onChange={next => {
            if (next !== path) harnessSwitch.change(next);
          }} onOpenChange={harnessSwitch.onOpenChange} />
        {pick ? <StartPicks {...catalog} fixedHarness settings="kind" flexibleUltracode
          supported={!service} engineSupported={service} disabled={busy} pick={pick}
          onChange={({ model, effort, ultracode }) => save({ ...row, model, effort, ultracode })} />
          : <span className="work-picks-muted">{t('workPicks.skipped')}</span>}
      </div> : <span className="work-picks-muted">{t('workPicks.yourDefaults')}</span>}
      {engineHint && <p className="kind-picks__hint">{engineHint}</p>}
    </div>
    {row && <div>
      <h3>{t('workPicks.startsIn')}</h3>
      <Select value={row.mode} size="sm" variant="pill" showLabel={false}
        disabled={busy} ariaLabel={t('workPicks.startsIn')} onValueChange={mode => {
          if (mode === 'manual' || mode === 'auto') save({ ...row, mode });
        }} options={[{ value: 'manual', label: t('workPicks.manual') }, { value: 'auto', label: t('workPicks.auto') }]} />
    </div>}
    {error && <p className="work-picks-error" role="alert">{t(error)}</p>}
  </section>;
}

export interface KindActionsProps {
  /* The kind's name, as the page's title shows it. */
  name: string;
  projectId: string | null;
  /* The row in this scope is the person's own, so it can go. */
  hasOwnRow: boolean;
  focusOnMount: boolean;
  writes: WriteGate;
  /* A write of the page runs, or a change of harness waits. */
  busy: boolean;
  /* Whether the page knows what a reset deletes, so its confirm can say it. */
  canReset: boolean;
  /* What the reset does, one paragraph each. */
  resetLines: readonly string[];
  /* Throws when the reset fails, which leaves the confirm open. */
  onReset: () => Promise<void>;
  onRemove: () => Promise<void>;
}

/* The ⋯ beside a kind's title: back to Factory's, after a confirm that says
   what goes, and off the person's rows. */
export function KindActions({ name, projectId, hasOwnRow, focusOnMount, writes, busy, canReset, resetLines, onReset, onRemove }: KindActionsProps) {
  const { t } = useTranslation('factory');
  const { error, run } = usePickWrite(projectId, writes);
  const [confirming, setConfirming] = useState(false);
  const focusActions = useCallback((button: HTMLButtonElement | null) => {
    if (button && focusOnMount) button.focus();
  }, [focusOnMount]);
  const action = (label: string, hint: string): ReactNode => <span className="work-picks-action">{label}<small>{hint}</small></span>;
  const items = [{
    id: 'reset', label: action(t('kindPages.reset', { kind: name }), t('kindPages.resetHint')), disabled: !canReset, onClick: () => setConfirming(true),
  }];
  const remove = {
    id: 'remove', danger: true,
    label: projectId ? action(t('workPicks.removeOverride'), t('workPicks.removeOverrideHint'))
      : action(t('workPicks.remove', { kind: name }), t('workPicks.removeHint', { kind: name })),
    onClick: () => { void run(onRemove); },
  };
  return <>
    <Menu ariaLabel={t('workPicks.actions', { kind: name })} width={280} align="end" side="bottom"
      trigger={<Button ref={focusActions} size="sm" variant="subtle" icon disabled={busy} aria-label={t('workPicks.actions', { kind: name })}>
        <MoreHorizontal size={15} aria-hidden /></Button>}
      items={hasOwnRow ? [...items, remove] : items} />
    <ConfirmModal open={confirming} title={t('kindPages.resetTitle', { kind: name })} destructive
      message={<div className="grid gap-3">{resetLines.map(line => <p key={line} className="m-0">{line}</p>)}</div>}
      confirmLabel={t('kindPages.resetConfirm')} busyLabel={t('kindPages.resetting')} busy={busy}
      error={error ? t(error) : undefined} onClose={() => setConfirming(false)}
      onConfirm={() => run(async () => { await onReset(); setConfirming(false); })} />
    {error && !confirming && <p className="work-picks-error" role="alert">{t(error)}</p>}
  </>;
}
