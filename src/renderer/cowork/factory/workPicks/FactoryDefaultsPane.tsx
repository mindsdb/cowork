import { useTranslation } from '../../../lib/i18n';
import { DEFAULT_FAMILY, isServiceHarness, type FactoryStartPick } from '../../../../shared/factory-contract';
import { SettingsGroup } from '../../views/settings/settingsLayout';
import { DEFAULT_START_PICK, StartPicks, type StartCatalog } from '../start/StartPicks';
import { listDefaultPicks, removeDefaultPick, saveDefaultPick, type DefaultFamily, type DefaultPickFields, type DefaultPickRow } from './api';
import { pathHarness, type StartPath } from '../harness/harnessOptions';
import { availablePicks, PERSONAL_DEFAULTS, PickLoadState, usePickRows, usePickWrite } from './pickSettings';
import './work-picks.css';

/* The default a path's line edits: the user's own Codex keeps its own, apart
   from the engine's, whose models are MindsHub's. */
function pathFamily(path: StartPath): DefaultFamily {
  return DEFAULT_FAMILY[pathHarness(path)];
}

function DefaultLine({ path, first, row, onStored, ...catalog }: StartCatalog & {
  path: StartPath; first: boolean; row?: DefaultPickRow;
  onStored: (family: DefaultFamily, stored: DefaultPickRow | null) => void;
}) {
  const { t } = useTranslation('factory');
  const { busy, error, run } = usePickWrite(PERSONAL_DEFAULTS);
  const harness = pathHarness(path);
  const family = pathFamily(path);
  const { model, effort, ultracode } = row ?? DEFAULT_START_PICK;
  const pick: FactoryStartPick = { harness, model, effort, ultracode };
  function change(next: DefaultPickFields) {
    void run(async () => {
      const fields = { model: next.model, effort: next.effort, ultracode: next.ultracode };
      if (fields.model === null && fields.effort === null && !fields.ultracode) {
        if (row) await removeDefaultPick(family);
        onStored(family, null);
      } else {
        onStored(family, await saveDefaultPick(family, fields));
      }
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
    <div className="work-picks-controls"><StartPicks {...catalog} fixedHarness settings="defaults" flexibleUltracode
      supported={!service} engineSupported={service} disabled={busy} pick={pick} onChange={change} /></div>
    {error && <p className="work-picks-error" role="alert">{t(error)}</p>}
  </div>;
}

function DefaultLines({ paths, ...catalog }: StartCatalog & { paths: StartPath[] }) {
  const { rows, setRows, error, retry } = usePickRows(PERSONAL_DEFAULTS, listDefaultPicks);
  if (!rows) return <PickLoadState error={error} retry={retry} />;
  function onStored(family: DefaultFamily, stored: DefaultPickRow | null) {
    setRows(current => (current ?? []).filter(row => row.harness !== family).concat(stored ? [stored] : []));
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
