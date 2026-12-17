/*
 * Settings › Factory › Health: what's running, and how much of each agent
 * Cowork can see. A read-only readout: every request it makes is a GET, and
 * nothing here writes.
 *
 * Each part shows from the build that carries it: a snapshot with no
 * `sessions` part leaves out Open agents, one with no `work_items` part names
 * each agent alone, and a 404 from the coverage route, or no coverage read
 * while desktop main says Factory is signed out (useFactoryHealth), leaves out
 * the coverage line and each row's share and telemetry state. None of these
 * is an error.
 */
import { useId } from 'react';

import Button from '../../components/ui/Button';
import { dateLocale } from '../../lib/scheduleWhen';
import { useBackendVersions } from '../../lib/useBackendVersions';
import { versionRows } from '../../lib/versionRows';
import { useTranslation } from '../../../lib/i18n';
import {
  isOlderVersion,
  MIN_RECORDED_CLAUDE_CODE_VERSION,
  MIN_RECORDED_CODEX_VERSION,
  type CliVersionRead,
  type FactoryCliVersions,
} from '../../../../shared/factory-cli';
import { compareFactoryApiMarkers, type FactoryVersionResult } from '../factoryVersion';
import { useFactoryVersion } from '../useFactoryVersion';
import { useCliVersions } from '../useCliVersions';
import { host } from '../../../platform/host';
import { Card } from './Card';
import { ENGINEER_HARNESS_ENTRIES, LAUNCH_PATHS_IN_MENU_ORDER, LAUNCH_PATH_ENTRIES, type FactoryCoverage, type SessionCoverage, type TelemetryState } from './coverage';
import { agentNamesTogether } from '../agents/agentNames';
import { harnessName } from '../harness/harnessName';
import type { HealthSnapshot, OpenAgentRow } from './snapshot';
import { useFactoryHealth, type HealthReading } from './useFactoryHealth';
import { UsageSummaryCard } from './UsageSummaryCard';
import type { WindowVersions } from './usageSummary';

const DASH = '—';
const SHORT_COMMIT = 7;

type Translate = (key: string, values?: Record<string, unknown>) => string;

/* A status word's color: green for good news, amber for a warning, and the
   label's gray for a state the board gives no color, such as "no turns yet". */
type Tone = 'ok' | 'warning' | 'plain';

interface Status {
  text: string;
  tone: Tone;
}

const TONE_CLASS: Record<Tone, string> = {
  ok: 'text-[var(--ok)]',
  warning: 'text-warning-text',
  plain: 'text-ink-3',
};

const NO_STATUS: Status = { text: '', tone: 'plain' };

function StatusText({ status }: { status: Status }) {
  return <span data-tone={status.tone} className={TONE_CLASS[status.tone]}>{status.text}</span>;
}

function percent(share: number): number {
  return Math.round(share * 100);
}

function clock(iso: string | Date): string {
  const date = typeof iso === 'string' ? new Date(iso) : iso;
  return date.toLocaleTimeString(dateLocale(), { hour: 'numeric', minute: '2-digit' });
}

function Row({ label, value, status, detail }: { label: string; value: string; status: Status; detail?: Status }) {
  return (
    /* `contents` lets the row's cells sit in the list's grid columns. A
       detail takes a line of its own under the value and status, so a long
       list, such as marker names, wraps at spaces across both columns. */
    <div className="contents">
      <dt className="text-ink-3 m-0">{label}</dt>
      <dd className="font-medium text-ink m-0 min-w-0 break-words">{value}</dd>
      <dd className="text-[12px] text-right m-0 min-w-0 break-words"><StatusText status={status} /></dd>
      {detail ? (
        <dd className="col-start-2 col-span-2 text-[12px] m-0 min-w-0 break-words"><StatusText status={detail} /></dd>
      ) : null}
    </div>
  );
}

function cliRow(t: Translate, read: CliVersionRead | undefined, minimum: string): { value: string; status: Status } {
  if (!read) return { value: DASH, status: NO_STATUS };
  if (read.kind === 'not_installed') return { value: DASH, status: { text: t('health.versions.notInstalled'), tone: 'warning' } };
  if (read.kind === 'failed') return { value: DASH, status: { text: t('health.versions.unreadable'), tone: 'warning' } };
  return {
    value: read.version,
    status: isOlderVersion(read.version, minimum)
      ? { text: t('health.versions.updateToRecord'), tone: 'warning' }
      : { text: t('health.versions.ok'), tone: 'ok' },
  };
}

/* The Factory row's status: current when the sidecar speaks this build's
   contract markers, else the markers each side lacks, or the integer version
   of a sidecar that predates markers. */
function apiStatus(t: Translate, result: Extract<FactoryVersionResult, { kind: 'version' }>): { status: Status; detail?: Status } {
  const differs = (text: string) => ({
    status: { text: t('health.versions.apiDiffers'), tone: 'warning' as const },
    detail: { text, tone: 'warning' as const },
  });
  if (result.markers === null) return differs(t('health.versions.predatesMarkers', { version: result.version }));
  const gap = compareFactoryApiMarkers(result.markers);
  const sidecarMarkers = gap.sidecarLacks.join(', ');
  const desktopMarkers = gap.desktopLacks.join(', ');
  if (sidecarMarkers && desktopMarkers) return differs(t('health.versions.bothLack', { sidecarMarkers, desktopMarkers }));
  if (sidecarMarkers) return differs(t('health.versions.sidecarLacks', { markers: sidecarMarkers }));
  if (desktopMarkers) return differs(t('health.versions.desktopLacks', { markers: desktopMarkers }));
  return { status: { text: t('health.versions.current'), tone: 'ok' } };
}

function Versions({ t, connected, cli }: { t: Translate; connected: boolean; cli: FactoryCliVersions | null }) {
  const { result } = useFactoryVersion();
  const backend = useBackendVersions(connected);
  /* The service's and Anton's values come from the same read and assembly
     Settings, Updates and the copied diagnostics use, so every readout
     agrees. */
  const rows = new Map(versionRows({
    versionInfo: null,
    bakedVersion: '',
    serverVersion: backend.server,
    antonVersion: backend.anton,
  }));
  const server = rows.get('Server') ?? DASH;
  const anton = rows.get('Agent') ?? DASH;
  /* Anton ships inside the service, so a missing version is news only when
     /health answered without one; while /health hasn't answered, the row
     keeps its bare dash. */
  let antonStatus = NO_STATUS;
  if (anton !== DASH) antonStatus = { text: t('health.versions.ok'), tone: 'ok' };
  else if (backend.state === 'ok') antonStatus = { text: t('health.versions.notInstalled'), tone: 'warning' };

  let factoryValue = DASH;
  let factoryStatus = NO_STATUS;
  let factoryDetail: Status | undefined;
  if (result?.kind === 'version') {
    factoryValue = result.commit
      ? t('health.versions.branchCommit', { branch: result.branch ?? DASH, commit: result.commit.slice(0, SHORT_COMMIT) })
      : result.branch ?? DASH;
    ({ status: factoryStatus, detail: factoryDetail } = apiStatus(t, result));
  }
  const claude = cliRow(t, cli?.claude, MIN_RECORDED_CLAUDE_CODE_VERSION);
  const codex = cliRow(t, cli?.codex, MIN_RECORDED_CODEX_VERSION);

  return (
    <Card title={t('health.versions.title')}>
      <dl className="m-0 grid grid-cols-[200px_minmax(0,1fr)_140px] gap-x-3.5 gap-y-1.5 py-2.5 font-body text-[13px]">
        <Row label={t('health.versions.factory')} value={factoryValue} status={factoryStatus} detail={factoryDetail} />
        <Row
          label={t('health.versions.service')}
          value={server === DASH ? DASH : t('health.versions.serviceName', { version: server })}
          status={connected
            ? { text: t('health.versions.connected'), tone: 'ok' }
            : { text: t('health.versions.notConnected'), tone: 'warning' }}
        />
        <Row label={t('health.versions.anton')} value={anton} status={antonStatus} />
        <Row label={t('health.versions.claude')} value={claude.value} status={claude.status} />
        <Row label={t('health.versions.codex')} value={codex.value} status={codex.status} />
      </dl>
    </Card>
  );
}

/* Only "on" is good news. "not used" is no warning and has no board color. */
const TELEMETRY_TONE: Record<TelemetryState, Tone> = {
  on: 'ok',
  off_user_exporter: 'warning',
  off_nothing_arriving: 'warning',
  codex_not_arriving: 'warning',
  not_used: 'plain',
};

function telemetryStatus(t: Translate, state: TelemetryState): Status {
  return {
    text: t('health.agents.telemetry', { state: t(`health.telemetry.${state}`) }),
    tone: TELEMETRY_TONE[state],
  };
}

function hookShare(t: Translate, coverage: SessionCoverage | undefined): Status | null {
  if (!coverage) return null;
  if (coverage.hook_turn_share === null) return { text: t('health.agents.noTurns'), tone: 'plain' };
  if (coverage.hook_turn_share === 0) return { text: t('health.agents.noHooks'), tone: 'warning' };
  return { text: t('health.agents.share', { percent: percent(coverage.hook_turn_share) }), tone: 'ok' };
}

function AgentRow({ t, agent, name, coverage }: {
  t: Translate;
  agent: OpenAgentRow;
  name: string;
  coverage: SessionCoverage | undefined;
}) {
  const seen = t('health.agents.harnessWatch', {
    harness: harnessName(t, agent.harness, agent.launch_mode),
    watch: t(`health.watch.${agent.watch_level}`),
  });
  const share = hookShare(t, coverage);
  /* With hooks seen, the last signal is the last hook. An agent Cowork
     watches some other way has a last signal but no last hook. */
  const last = t(agent.watch_level === 'full' ? 'health.agents.lastHook' : 'health.agents.lastSignal', {
    time: clock(agent.last_signal_at),
  });
  /* A Codex tab sends its hooks only once the user trusts Cowork's hooks in
     Codex, and its watch level is `full` only while they arrive. */
  let hookTrust: Status | null = null;
  if (agent.harness === 'codex_tab') {
    hookTrust = agent.watch_level === 'full'
      ? { text: t('health.agents.hooksTrusted'), tone: 'ok' }
      : { text: t('health.agents.hooksNotTrusted'), tone: 'warning' };
  }
  const telemetry = [coverage ? telemetryStatus(t, coverage.telemetry) : null, hookTrust]
    .filter((status): status is Status => status !== null);
  return (
    <li className="grid grid-cols-[220px_minmax(0,1fr)_110px_210px] gap-x-3.5 font-body text-[13px]">
      <span className="text-ink-3 min-w-0 break-words">{name}</span>
      <span className="font-medium text-ink min-w-0 break-words">{[seen, last].join(' · ')}</span>
      <span className="text-[12px] text-right min-w-0">{share ? <StatusText status={share} /> : null}</span>
      <span className="text-[12px] text-right min-w-0">
        {telemetry.map((status, index) => (
          <span key={status.text}>
            {index > 0 ? <span className="text-ink-3"> · </span> : null}
            <StatusText status={status} />
          </span>
        ))}
      </span>
    </li>
  );
}

type ProjectName = (projectId: string) => string | undefined;

/* Each row names its agent and the work item it is on, or its project for an
   agent on none, such as a coordinator. The agents whose rows end in the same
   words are told apart by their own names. */
function rowNames(t: Translate, { sessions, workItemTitles }: HealthSnapshot, agents: readonly OpenAgentRow[],
  projectName: ProjectName | undefined): Map<string, string> {
  const places = new Map<string | undefined, OpenAgentRow[]>();
  for (const agent of agents) {
    const place = agent.work_item_id ? workItemTitles?.get(agent.work_item_id) : projectName?.(agent.project_id);
    places.set(place, [...places.get(place) ?? [], agent]);
  }
  const names = new Map<string, string>();
  for (const [place, together] of places) {
    agentNamesTogether(t, { sessions, work_items: [] }, together.map(agent => ({ sessionId: agent.session_id, name: agent.name })))
      .forEach((agent, index) => {
        names.set(together[index].session_id, place ? t('health.agents.nameWithWorkItem', { agent, workItem: place }) : agent);
      });
  }
  return names;
}

function OpenAgents({ t, reading, projectName }: { t: Translate; reading: HealthReading; projectName?: ProjectName }) {
  const { agents } = reading.snapshot;
  if (agents === null) return null;
  const names = rowNames(t, reading.snapshot, agents, projectName);
  const bySession = new Map((reading.coverage?.sessions ?? []).map((row) => [row.session_id, row]));
  return (
    <Card title={t('health.agents.title')}>
      {agents.length ? (
        <ul className="m-0 p-0 py-2.5 list-none flex flex-col gap-1.5">
          {agents.map((agent) => (
            <AgentRow
              key={agent.session_id}
              t={t}
              agent={agent}
              name={names.get(agent.session_id) ?? agent.name}
              coverage={bySession.get(agent.session_id)}
            />
          ))}
        </ul>
      ) : (
        <p className="font-body text-[13px] text-ink-3 m-0 mt-2 mb-3">{t('health.agents.none')}</p>
      )}
    </Card>
  );
}

function Coverage({ t, coverage }: { t: Translate; coverage: FactoryCoverage }) {
  return (
    <Card title={t('health.coverage.title')}>
      <p className="font-body text-xs text-ink-3 m-0">{t('health.coverage.subtitle')}</p>
      <ul className="m-0 p-0 pt-2 list-none flex flex-col gap-1">
        {coverage.groups.map((group) => {
          const values = {
            path: t(`harnessMenu.${LAUNCH_PATH_ENTRIES[group.launch_path]}`),
            version: group.harness_version ?? DASH,
            source: t(`health.coverage.sources.${group.source}`),
            incomplete: group.incomplete_turns,
          };
          const makers = Object.entries(group.requests_by_maker)
            .map(([maker, count]) => t('health.coverage.makerCount', { count, maker: t(`health.coverage.makers.${maker}`) }));
          return (
            <li
              key={`${group.user_id}:${group.agent}:${group.launch_path}:${group.harness_version ?? ''}:${group.source}`}
              className="flex flex-col font-body text-sm text-ink"
            >
              <span>
                {group.turns
                  ? t('health.coverage.group', {
                    ...values,
                    percent: percent(group.turns_with_requests / group.turns),
                    turns: group.turns,
                  })
                  : t('health.coverage.groupNoTurns', values)}
              </span>
              {makers.length ? (
                <span className="text-xs text-ink-3">{t('health.coverage.makersLine', { makers: makers.join(', ') })}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {coverage.engineers.length ? (
        <ul className="m-0 p-0 list-none flex flex-col gap-1 mt-1 mb-2.5">
          {coverage.engineers.map((row) => {
            const paths = LAUNCH_PATHS_IN_MENU_ORDER.flatMap((path) => {
              const count = row.per_path[path];
              return count === undefined ? [] : [t('health.coverage.pathCount', { count, path: t(`harnessMenu.${LAUNCH_PATH_ENTRIES[path]}`) })];
            }).join(', ');
            const values = { harness: t(`harnessMenu.${ENGINEER_HARNESS_ENTRIES[row.harness]}`), count: row.engineers };
            return (
              <li key={row.harness} className="font-body text-sm text-ink">
                {paths
                  ? t('health.coverage.engineersByPath', { ...values, paths })
                  : t('health.coverage.engineers', values)}
              </li>
            );
          })}
        </ul>
      ) : null}
    </Card>
  );
}

/* The versions only the window reads, for the usage summary, or null while
   desktop main still reads the CLIs' versions, so an early export can't leave
   them out. A CLI that isn't installed or couldn't be read sends nothing, and
   so does a shell with no bridge to read them. */
function windowVersions(cli: FactoryCliVersions | null): WindowVersions | null {
  if (host.factoryHealth && cli === null) return null;
  const read = (value: CliVersionRead | undefined) => (value?.kind === 'version' ? value.version : null);
  const app = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '';
  return { app: app || null, claude: read(cli?.claude), codex: read(cli?.codex) };
}

/** The Health pane. `connected` is whether Cowork's service answers now. */
export function FactoryHealthPane({ connected = true, projectName }: { connected?: boolean; projectName?: ProjectName }) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const { load, retry } = useFactoryHealth(connected);
  /* Read once here, so the Versions card and the export send the same values. */
  const cli = useCliVersions();
  const reading = load.kind === 'ready' ? load.reading : null;
  /* An older reading on screen says how old it is: while the service is
     down, and after a refresh that failed while it was up. */
  let asOfLine: string | null = null;
  if (reading && !connected) asOfLine = t('health.states.reconnecting', { time: clock(reading.asOf) });
  else if (reading && load.kind === 'ready' && load.stale) asOfLine = t('health.states.stale', { time: clock(reading.asOf) });

  return (
    <section className="flex flex-col gap-3.5" aria-labelledby={titleId}>
      <div>
        <h2 id={titleId} className="font-body text-[22px] font-semibold text-ink m-0">{t('health.title')}</h2>
        <p className="font-body text-[13px] text-ink-3 m-0 mt-1">{t('health.subtitle')}</p>
        {asOfLine ? (
          <p role="status" className="font-body text-xs text-ink-3 m-0 mt-1">{asOfLine}</p>
        ) : null}
      </div>
      <Versions t={t} connected={connected} cli={cli} />
      {load.kind === 'failed' ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="font-body text-sm font-medium text-danger m-0">{t('health.states.failed')}</p>
          <Button onClick={retry}>{t('health.states.retry')}</Button>
        </div>
      ) : null}
      {load.kind === 'loading' && connected ? (
        <p className="font-body text-sm text-ink-3 m-0">{t('health.states.loading')}</p>
      ) : null}
      {reading ? <OpenAgents t={t} reading={reading} projectName={projectName} /> : null}
      {reading?.coverage ? <Coverage t={t} coverage={reading.coverage} /> : null}
      <UsageSummaryCard connected={connected} versions={windowVersions(cli)} />
    </section>
  );
}
