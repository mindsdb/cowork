import { useEffect, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { DEFAULT_FAMILY, isServiceHarness, type FactoryStartPick, type StartHarness } from '../../../../shared/factory-contract';
import { SettingsGroup } from '../../views/settings/settingsLayout';
import { readStartPrefill } from '../start/startRequest';
import { DEFAULT_START_PICK, StartPicks, type StartCatalog } from '../start/StartPicks';
import { listDefaultPicks, saveDefaultPick, type DefaultFamily, type DefaultPickFields, type DefaultPickRow } from './api';
import { pathHarness, type StartPath } from '../harness/harnessOptions';
import { availablePicks, PERSONAL_DEFAULTS, PickLoadState, usePickRows, usePickWrite } from './pickSettings';
import '../parts/parts.css';
import '../start/start-box.css';
import './work-picks.css';

/* The default a path's line edits: the user's own Codex keeps its own, apart
   from the engine's, whose models are MindsHub's. */
function pathFamily(path: StartPath): DefaultFamily {
  return DEFAULT_FAMILY[pathHarness(path)];
}

/* The model, effort and Ultracode the sidecar recommends for `harness`, which
   a line with no saved default shows, read while `wanted`. Null until the
   read answers, when it fails, and when the sidecar recommends none. */
function useRecommendedPick(harness: StartHarness, wanted: boolean): DefaultPickFields | null {
  const [recommended, setRecommended] = useState<DefaultPickFields | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    void readStartPrefill(null, null, controller.signal, harness).then(({ prefill, prefill_source }) => {
      if (controller.signal.aborted || prefill_source !== 'recommended') return;
      setRecommended({ model: prefill.model, effort: prefill.effort, ultracode: prefill.ultracode });
    }, () => {});
    return () => controller.abort();
  }, [harness, wanted]);
  return wanted ? recommended : null;
}

function DefaultLine({ path, first, row, onStored, ...catalog }: StartCatalog & {
  path: StartPath; first: boolean; row?: DefaultPickRow;
  onStored: (family: DefaultFamily, stored: DefaultPickRow) => void;
}) {
  const { t } = useTranslation('factory');
  const { busy, error, run } = usePickWrite(PERSONAL_DEFAULTS);
  const harness = pathHarness(path);
  const family = pathFamily(path);
  /* With no saved default the line shows the recommended pick, which a
     Start opens on too, and saves nothing until the user changes it. A saved
     default with nothing picked shows the harness's own defaults. */
  const recommended = useRecommendedPick(harness, !row);
  const { model, effort, ultracode } = row ?? recommended ?? DEFAULT_START_PICK;
  const pick: FactoryStartPick = { harness, model, effort, ultracode };
  /* A line cleared to no model, no effort and no Ultracode saves that too:
     it is the user's choice of the harness's own defaults, which a Start then
     opens on in place of the recommended pick. */
  function change(next: DefaultPickFields) {
    void run(async () => {
      onStored(family, await saveDefaultPick(family, { model: next.model, effort: next.effort, ultracode: next.ultracode }));
    });
  }
  /* Each Codex line names its path, as a closed pick does, since the two
     take different models. Claude Code's one line holds both of its paths,
     so it reads "Claude", the menu's name for Claude with no path. */
  const label = t('harnessMenu.' + (harness === 'claude_code' ? 'claude' : path));
  /* Settings lists a terminal path only where terminal tabs run (availablePicks). */
  const service = isServiceHarness(harness);
  return <div className="work-picks-default-row" role="group" aria-label={label}>
    <div><strong>{label}</strong>{first && <p>{t('workPicks.firstDefault')}</p>}</div>
    <div className="work-picks-controls">
      {recommended && <span className="factory-start__suggested">{t('workPicks.recommended')}</span>}
      <StartPicks {...catalog} fixedHarness settings="defaults" flexibleUltracode
        supported={!service} engineSupported={service} disabled={busy} pick={pick} onChange={change} /></div>
    {error && <p className="work-picks-error" role="alert">{t(error)}</p>}
  </div>;
}

function DefaultLines({ paths, ...catalog }: StartCatalog & { paths: StartPath[] }) {
  const { rows, setRows, error, retry } = usePickRows(PERSONAL_DEFAULTS, listDefaultPicks);
  if (!rows) return <PickLoadState error={error} retry={retry} />;
  function onStored(family: DefaultFamily, stored: DefaultPickRow) {
    setRows(current => (current ?? []).filter(row => row.harness !== family).concat(stored));
  }
  return paths.map((path, index) => <DefaultLine key={path} {...catalog} path={path} first={index === 0}
    row={rows.find(row => row.harness === pathFamily(path))} onStored={onStored} />);
}

/* One line per available path, each on its own default. */
export function FactoryDefaultsPane(catalog: StartCatalog) {
  const { t } = useTranslation('factory');
  // Both Claude launch modes use the same family default.
  const paths = availablePicks().options.map(option => option.path).filter(path => path !== 'claudeMindsHub');
  return <SettingsGroup title={t('workPicks.defaultsTitle')}>
    {paths.length ? <DefaultLines {...catalog} paths={paths} /> : <p>{t('workPicks.noneAvailable')}</p>}
  </SettingsGroup>;
}
