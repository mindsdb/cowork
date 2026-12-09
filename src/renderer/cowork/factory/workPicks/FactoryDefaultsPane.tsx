import { useTranslation } from '../../../lib/i18n';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import { SettingsGroup } from '../../views/settings/settingsLayout';
import { DEFAULT_START_PICK, StartPicks, type StartCatalog } from '../start/StartPicks';
import { listDefaultPicks, removeDefaultPick, saveDefaultPick, type DefaultFamily, type DefaultPickFields, type DefaultPickRow } from './api';
import type { StartPath } from '../harness/harnessOptions';
import { availablePicks, PERSONAL_DEFAULTS, PickLoadState, usePickRows, usePickWrite } from './pickSettings';
import './work-picks.css';

function DefaultLine({ path, first, row, onStored, ...catalog }: StartCatalog & {
  path: StartPath; first: boolean; row?: DefaultPickRow;
  onStored: (family: DefaultFamily, stored: DefaultPickRow | null) => void;
}) {
  const { t } = useTranslation('factory');
  const { busy, error, run } = usePickWrite(PERSONAL_DEFAULTS);
  const claude = path === 'claudeOwn';
  const family = claude ? 'claude_code' : 'codex';
  const { model, effort, ultracode } = row ?? DEFAULT_START_PICK;
  const pick: FactoryStartPick = { harness: claude ? 'claude_code' : 'codex_engine', model, effort, ultracode };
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
  const label = t(claude ? 'workPicks.claudeCode' : 'harnessMenu.codex');
  return <div className="work-picks-default-row" role="group" aria-label={label}>
    <div><strong>{label}</strong>{first && <p>{t('workPicks.firstDefault')}</p>}</div>
    <div className="work-picks-controls"><StartPicks {...catalog} fixedHarness settings="defaults" flexibleUltracode
      supported={claude} engineSupported={!claude} disabled={busy} pick={pick} onChange={change} /></div>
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
    row={rows.find(row => row.harness === (path === 'claudeOwn' ? 'claude_code' : 'codex'))} onStored={onStored} />);
}

export function FactoryDefaultsPane(catalog: StartCatalog) {
  const { t } = useTranslation('factory');
  /* One line per family: the sidecar keeps one Codex default for both Codex
     paths, and the line edits it as the engine's, whose efforts it checks. */
  const paths = availablePicks().options.map(option => option.path)
    .filter((path, index, all) => path !== 'codexOwn' || !all.slice(0, index).includes('codexMindsHub'));
  return <SettingsGroup title={t('workPicks.defaultsTitle')}>
    {paths.length ? <DefaultLines {...catalog} paths={paths} /> : <p>{t('workPicks.noneAvailable')}</p>}
  </SettingsGroup>;
}
