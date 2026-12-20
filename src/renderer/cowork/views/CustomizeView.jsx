import { diagnostic } from '../../../shared/diagnostics';
// Connect Apps and Data — the page that lists everything the user has
// hooked Anton up with. Mirrors the Projects page layout (header +
// filter row + grid of cards + empty state). The "+ Connect" CTA
// routes to the existing connect-data workflow at route='connect'.
//
// Replaces the previous directory-of-planned-connectors page; only
// real, configured connections show up here. Empty state nudges the
// user to wire something up.

import { useEffect, useEffectEvent, useMemo, useRef, useState, useInsertionEffect } from 'react';
import Ico from '../components/Icons';
import { Alert, Button, Select } from '../components/ui';
import {
  CONNECTIONS_VAULT_KEEP,
  deleteDatasource,
  deleteCustomConnection,
  deleteDatasourceConnection,
  fetchConnector,
  fetchDatasources,
  fetchSavedConnection,
  listCustomConnections,
  listDatasourceConnections,
  listSharedDatasourceConnections,
  patchConnectionAccessMode,
  retryDatasourceValidation,
} from '../api';
import { useOrgMode } from '../../lib/orgMode';
import {
  datasourceAudienceChoice, isDatasourceRow, isSharedWithYouRow, toDatasourceRows, toSharedDatasourceRows,
} from '../lib/datasourceConnectionRows';
import { AUDIENCE_CHOICE, groupConnectionsBySection } from '../lib/orgSharing';
import { useSharingOrgName } from '../hooks/useOrgSharing';
import { SharingSectionTitle } from '../components/SharingSectionTitle';
import { isCustomConnectionRow, toCustomConnectionRows } from '../lib/customConnect';
import { usePendingDatasourceRefresh } from '../hooks/usePendingDatasourceRefresh';
import DatasourceDetailPanel from '../components/connector/DatasourceDetailPanel';
import DatasourceShareDialog from '../components/connector/DatasourceShareDialog';
import { host } from '../../platform/host';
import Spinner from '../components/ui/Spinner';
import {
  PageHeader,
  FilterRow,
  SearchInput,
  SortPill,
  CollectionState,
  CardGrid,
  ListGroup,
  ViewToggle,
  useCollectionShortcut,
  useCollectionView,
} from '../components/collection';
import { cn } from '../lib/cn';
import SharePointSetupModal, { SHAREPOINT_ENGINE } from '../components/sharepoint/SharePointSetupModal';
import { connectionIdentity, humanLabel } from '../lib/connectionIdentity';
import ConnectionCard, { ConnectionRow } from '../components/connector/ConnectionCard';
import { useConfirm } from '../components/ConfirmModal';
import CustomMcpDetailSection from '../components/connector/CustomMcpDetailSection';
import { disconnectCustomMcp, isCustomMcp } from '../lib/customMcp';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../components/ui/Modal';
import { useTranslation } from '../../lib/i18n';
import { productName } from '../../lib/deploymentBrand';

// ─── Header ──────────────────────────────────────────────────────────────

function ConnectButton({ onClick }) {
  const { t } = useTranslation('library');
  return (
    <Button variant="primary" onClick={onClick}>
      {Ico.plus(14)} {t('connections.connect')}
    </Button>
  );
}

// Sort options for the connections collection.
const SORT_OPTIONS = [
  { id: 'recent', labelKey: 'skills.sort.recent' },
  { id: 'name',   labelKey: 'skills.sort.name' },
  { id: 'engine', labelKey: 'connections.sortEngine' },
];

function ConnectionsCounts({ search, total, filtered }) {
  const { t } = useTranslation('library');
  const filterActive = (search || '').trim().length > 0;
  const countText = filterActive
    ? t('connections.countFiltered', { shown: filtered, total })
    : t('connections.count', { count: total });
  return <>{countText}</>;
}

// ─── Connection detail panel ──────────────────────────────────────────────

/* The UI note beside a connection someone else shares with the caller.
   cowork-server answers this same sentence (SHARED_CONNECTION_REFUSAL in
   cowork/services/connectors/layered_vault.py) when it refuses a change to any
   connection the caller can't change, one the operator provides included; the
   operator's own gets the operator note (connections.operatorNote) in the UI
   below. The creator of a shared connection is told, beside a setting others
   pick up, that each turn reads it live from its creator's vault
   (skillModal.ownSharedChangeNote). */

function fmtDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
    });
  } catch { return iso; }
}

function MetaRow({ label, value }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="w-[100px] shrink-0 font-[family-name:var(--font-body)] text-[12px] text-ink-4">{label}</span>
      <span className="truncate text-[12px] text-ink">{value || '—'}</span>
    </div>
  );
}

function ConnectionDetailPanel({ connection, onClose, onReconnect, onEditSharePoint, onDisconnect, onAccessModeChanged }) {
  const { t } = useTranslation('library');
  const [confirm, confirmModal] = useConfirm();
  const [spec, setSpec] = useState(null);
  const [saved, setSaved] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pickerState, setPickerState] = useState({ status: 'idle' });
  // "Edit access" (ENG-487) — no existing connector has an editable-
  // after-connect setting, so this is its own small piece of state rather
  // than reusing pickerState's shape.
  const [accessModeState, setAccessModeState] = useState({ status: 'idle' });
  // Bumped by both handleCancelPicker AND every new handlePickFiles call, so
  // a pick attempt's own continuation can tell whether it's still the
  // active one — a single shared boolean "was cancel ever clicked" flag
  // let a fast cancel-then-repick have the FIRST attempt's stale resolution
  // clobber the second attempt's live state, since resetting the flag for
  // the new attempt made the old attempt's cancelled-check pass too. Must
  // be declared before the `if (!connection) return null;` below — every
  // render must call the same hooks (Rules of Hooks).
  const pickerAttemptRef = useRef(0);
  // Same reasoning as pickerAttemptRef, found in code review: without it, an
  // in-flight access-mode PATCH that resolves after the user has switched to
  // a DIFFERENT connection would patch the wrong (now-displayed) connection's
  // local state via the stale closure over `setSaved`.
  const accessModeAttemptRef = useRef(0);

  const connEngine = connection?.engine;
  const connName = connection?.name;
  // The panel starts over for each connection it is shown.
  const [seen, setSeen] = useState({ connEngine, connName });
  if (seen.connEngine !== connEngine || seen.connName !== connName) {
    setSeen({ connEngine, connName });
    if (connection) {
      setLoading(true);
      setSpec(null);
      setSaved(null);
      setPickerState({ status: 'idle' });
      setAccessModeState({ status: 'idle' });
    }
  }
  const shown = !!connection;
  useEffect(() => {
    if (!shown) return;
    accessModeAttemptRef.current++; // invalidate any in-flight PATCH from the connection we're leaving
    Promise.all([
      fetchConnector(connEngine).catch(() => null),
      fetchSavedConnection(connEngine, connName).catch(() => null),
    ]).then(([connSpec, savedData]) => {
      setSpec(connSpec);
      setSaved(savedData);
      setLoading(false);
      const rawPicked = savedData?.fields?._picked_files;
      if (rawPicked) {
        try {
          setPickerState({ status: 'done', files: JSON.parse(rawPicked) });
        } catch {
          // Malformed field — behave as if nothing was picked yet rather
          // than crash the panel.
        }
      }
    });
  }, [shown, connEngine, connName]);

  if (!connection) return null;

  /* Read-only when either the list row or the detail response says
     `managed: true`; a connection without the field, or the caller's own
     shared connection (`shared: true` alone), keeps every control. */
  const managed = connection.managed === true || saved?.managed === true;
  /* With `managed` false, the caller's own connection that others use. */
  const shared = connection.shared === true || saved?.shared === true;
  const secureKeys = new Set(saved?.secureKeys || []);
  const vaultFields = saved?.fields || {};
  const vaultKeys = new Set(Object.keys(vaultFields));

  // Find the form method whose field names best overlap with the stored
  // vault keys so we can supplement display with any expected-but-empty
  // params (e.g. a 'username' field that was left blank when saving).
  const methods = spec?.form?.methods || [];
  let bestMethod = null, bestScore = -1;
  for (const m of methods) {
    const score = (m.fields || []).filter((f) => vaultKeys.has(f.name)).length;
    if (score > bestScore) { bestScore = score; bestMethod = m; }
  }
  const specFields = bestMethod?.fields || spec?.form?.fields || [];
  const specKeys = new Set(specFields.map((f) => f.name));

  const handlePickFiles = async () => {
    const accountEmail = vaultFields.account_email;
    if (!accountEmail) {
      setPickerState({ status: 'error', reason: t('connections.drive.noAccountEmail') });
      return;
    }
    // Claim this attempt's own id — a stale attempt's continuation (below)
    // checks this against the CURRENT ref value, not a shared "was cancel
    // ever clicked" boolean, so a fast cancel-then-repick can't have the
    // first attempt's late resolution clobber the second attempt's state.
    const attemptId = ++pickerAttemptRef.current;
    setPickerState({ status: 'waiting' });
    try {
      const result = await host.pickDriveFiles(connection.engine, connection.name, accountEmail);
      if (pickerAttemptRef.current !== attemptId) return; // superseded — cancelled or a newer pick started
      if (!result.ok) {
        setPickerState({ status: 'error', reason: result.reason || t('connections.drive.pickerFailed') });
        return;
      }
      setPickerState({ status: 'done', files: result.files || [], failed: result.failed || [] });
    } catch (err) {
      if (pickerAttemptRef.current !== attemptId) return;
      setPickerState({ status: 'error', reason: err?.message || String(err) });
    }
  };

  const handleCancelPicker = () => {
    pickerAttemptRef.current++; // invalidates the in-flight attempt's eventual resolution
    host.cancelDrivePicker();
    setPickerState({ status: 'idle' });
  };

  const handleChangeAccessMode = async (nextMode) => {
    const attemptId = ++accessModeAttemptRef.current;
    const engine = connection.engine;
    const name = connection.name;
    setAccessModeState({ status: 'saving' });
    try {
      await patchConnectionAccessMode(engine, name, nextMode);
      if (accessModeAttemptRef.current !== attemptId) return; // superseded — a different connection is now open
      setSaved((prev) => (prev ? { ...prev, fields: { ...prev.fields, _access_mode: nextMode } } : prev));
      setAccessModeState({ status: 'idle' });
      onAccessModeChanged?.(engine, name, nextMode);
    } catch (err) {
      if (accessModeAttemptRef.current !== attemptId) return;
      setAccessModeState({ status: 'error', reason: err?.message || String(err) });
    }
  };

  // Display list: spec fields in order (vault value where available),
  // followed by any vault fields not covered by the spec.
  const displayFields = [
    ...specFields.map((f) => ({
      key: f.name,
      label: f.label || humanLabel(f.name),
      value: vaultFields[f.name] ?? null,
      isSecret: f.secret === true || f.type === 'password'
        || secureKeys.has(f.name) || vaultFields[f.name] === CONNECTIONS_VAULT_KEEP,
    })),
    ...Object.entries(vaultFields)
      .filter(([k]) => !specKeys.has(k) && k !== '_picked_files')
      .map(([key, value]) => ({
        key,
        label: humanLabel(key),
        value,
        isSecret: secureKeys.has(key) || value === CONNECTIONS_VAULT_KEEP,
      })),
  ];

  return (
    <>
      <Modal
        open
        onClose={onClose}
        placement="right"
        width="min(400px, calc(100vw - 16px))"
        height="calc(100dvh - 16px)"
        labelledBy="connection-detail-title"
      >
        <ModalHeader
          id="connection-detail-title"
          title={spec?.label || connection.engine}
          subtitle={<span className="font-[family-name:var(--font-mono)] text-xs text-ink-4">{connection.name}</span>}
          onClose={onClose}
          leading={(
            <span className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-surface-2">
              {spec?.logo_url
                ? <img src={spec.logo_url} alt="" className="h-[22px] w-[22px] object-contain" />
                : <span className="inline-flex text-ink-3">{Ico.database(20)}</span>
              }
            </span>
          )}
        />

        <ModalBody padding="18px 20px">
          {/* A managed connection has no Reconnect or Disconnect, so its
              alert names who can reconnect it instead: whoever shared it, or
              the operator for one no person shared. */}
          {saved?.fields?.status === 'needs_reconnect' && (
            <div className="mb-4">
              <Alert variant="warning" title={t('connections.reconnectRequired')}>
                {!managed
                  ? t('connections.expired.own')
                  : shared
                    ? t('connections.expired.shared')
                    : t('connections.expired.operator')}
              </Alert>
            </div>
          )}
          {managed && (
            <p className="m-0 mb-4 text-[12px] text-ink-3" role="note">
              {shared ? t('connections.sharedNote') : t('connections.operatorNote')}
            </p>
          )}
          {loading ? (
            <div className="text-[13px] text-ink-4">{t('recipients.loading')}</div>
          ) : (
            <>
              {/* Meta */}
              <div className="mb-5 flex flex-col gap-2 rounded-lg border border-solid border-line bg-surface-2 py-3 px-[14px]">
                <MetaRow label={t('connections.sortEngine')} value={connection.engine} />
                {saved?.updatedAt && <MetaRow label={t('connections.lastUpdated')} value={fmtDate(saved.updatedAt)} />}
                {saved?.createdAt && <MetaRow label={t('connections.connected')} value={fmtDate(saved.createdAt)} />}
              </div>

              {/* Credentials */}
              {displayFields.length > 0 && (
                <>
                  <div className="section-label mb-2">
                    {t('connections.credentials')}
                  </div>
                  <div className="mb-5 overflow-hidden rounded-lg border border-solid border-line">
                    {displayFields.map((f, i) => (
                      <div
                        key={f.key}
                        className={cn(
                          'flex items-center gap-2.5 bg-surface py-2.5 px-[14px]',
                          i < displayFields.length - 1 ? 'border-b border-x-0 border-t-0 border-solid border-line' : 'border-0',
                        )}
                      >
                        <span className="w-[120px] shrink-0 font-[family-name:var(--font-body)] text-[12px] font-medium text-ink-3">
                          {f.label}
                        </span>
                        <span
                          className={cn(
                            'flex-1 truncate font-[family-name:var(--font-mono)] text-[12px]',
                            (f.isSecret || !f.value) ? 'text-ink-4' : 'text-ink',
                            (!f.isSecret && !f.value) && 'italic',
                          )}
                        >
                          {f.isSecret ? t('connections.secretSaved') : (f.value || '—')}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* Drive file access — drive.file only grants the app files
                  it creates itself; picking files here grants access to
                  existing ones without widening the OAuth scope. */}
              {connection.engine === 'google_drive' && !managed && (
                <>
                  <div className="section-label mb-2">
                    {t('connections.drive.title')}
                  </div>
                  <div className="mb-5 flex flex-col gap-2.5 rounded-lg border border-solid border-line py-3 px-[14px]">
                    <div className="text-[12px] leading-normal text-ink-3">
                      {t('connections.drive.intro')}
                    </div>
                    {pickerState.status === 'waiting' ? (
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Spinner className="text-ink-3" />
                        <span className="text-[12px] text-ink-3">
                          {t('connections.drive.waiting')}
                        </span>
                        <Button variant="subtle" size="sm" onClick={handleCancelPicker}>
                          {t('skillModal.cancel')}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        onClick={handlePickFiles}
                        className="self-start"
                      >
                        {t('connections.drive.select')}
                      </Button>
                    )}
                    {pickerState.status === 'error' && (
                      <div className="text-[12px] text-danger">{pickerState.reason}</div>
                    )}
                    {pickerState.status === 'done' && pickerState.failed?.length > 0 && (
                      <Alert variant="danger">
                        {t('connections.drive.failed', { count: pickerState.failed.length })}
                        <ul className="mt-1 mx-0 mb-0 pl-[18px]">
                          {pickerState.failed.map((f) => (
                            <li key={f.id}>{f.name} ({f.reason})</li>
                          ))}
                        </ul>
                      </Alert>
                    )}
                    {pickerState.status === 'done' && pickerState.files.length === 0 && (
                      <div className="text-[12px] italic text-ink-4">{t('connections.drive.noFiles')}</div>
                    )}
                    {pickerState.status === 'done' && pickerState.files.length > 0 && (
                      <div className="flex flex-col gap-1.5">
                        <div className="text-[12px] text-ink-3">
                          {t('connections.drive.granted', { count: pickerState.files.length })}
                        </div>
                        {pickerState.files.map((f) => (
                          <a
                            key={f.id}
                            href={f.url}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center gap-2 overflow-hidden rounded-md bg-surface-2 py-1 px-1.5 text-[12px] text-ink no-underline"
                          >
                            {f.iconUrl && <img src={f.iconUrl} alt="" className="h-3.5 w-3.5 shrink-0" />}
                            <span className="truncate">{f.name}</span>
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* SharePoint keeps its key and sites behind its own routes,
                  which check the key with Microsoft before saving. */}
              {connection.engine === SHAREPOINT_ENGINE && !managed && (
                <>
                  <div className="section-label mb-2">
                    {t('connections.sharepoint.title')}
                  </div>
                  <div className="mb-5 flex flex-col gap-2.5 rounded-lg border border-solid border-line py-3 px-[14px]">
                    <div className="text-[12px] leading-normal text-ink-3">
                      {t('connections.sharepoint.intro', { product: productName('Cowork') })}
                    </div>
                    <Button size="sm" onClick={() => onEditSharePoint?.(connection)} className="self-start">
                      {t('connections.sharepoint.edit')}
                    </Button>
                  </div>
                </>
              )}

              {/* Tool access — only MCP-based connections have this
                  (ENG-487, HubSpot first): every other connector's access
                  is fixed by whatever OAuth scopes it requested at connect
                  time, with no after-the-fact control. `saved.method`, not
                  `vaultFields._method`: the local-mode detail endpoint pops
                  `_method` out of `fields` and promotes it to this top-level
                  field (connections.py's ConnectionDetailResponse) — the
                  same field `handleDelete` above already reads it from. A
                  test double that leaves `_method` nested under `fields`
                  instead would pass without ever exercising the real shape. */}
              {/* A custom MCP server keeps its tools and login behind the host
                  (main on desktop, auth on the web); its own section replaces the access mode. */}
              {isCustomMcp(connection.engine) && !managed && (
                <CustomMcpDetailSection
                  // A new panel per connection: answers meant for the last one land nowhere.
                  key={connection.name}
                  connection={connection}
                  confirm={confirm}
                  onDisconnect={async (conn) => {
                    if (await onDisconnect?.(conn)) onClose();
                  }}
                />
              )}

              {saved?.method === 'mcp' && !managed && !isCustomMcp(connection.engine) && (
                <>
                  <div className="section-label mb-2">
                    {t('connections.toolAccess.title')}
                  </div>
                  <div className="mb-5 flex flex-col gap-2.5 rounded-lg border border-solid border-line py-3 px-[14px]">
                    <div className="text-[12px] leading-normal text-ink-3">
                      {t('connections.toolAccess.intro')}
                    </div>
                    {shared && (
                      <p className="m-0 text-[12px] text-ink-3" role="note">{t('skillModal.ownSharedChangeNote')}</p>
                    )}
                    <Select
                      value={vaultFields._access_mode || 'read'}
                      onValueChange={handleChangeAccessMode}
                      disabled={accessModeState.status === 'saving'}
                      options={[
                        { value: 'read', label: t('skillCard.readOnly') },
                        { value: 'write', label: t('connections.toolAccess.write') },
                        { value: 'none', label: t('connections.toolAccess.none') },
                      ]}
                    />
                    {accessModeState.status === 'error' && (
                      <div className="text-[12px] text-danger">{accessModeState.reason}</div>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </ModalBody>

        {/* Disconnecting is the card's own flow; the drawer only manages. A
            managed connection has no Reconnect here either. */}
        <ModalFooter cancel={<Button variant="subtle" onClick={onClose}>{t('connections.close')}</Button>}>
          {spec && !managed && (
            <Button
              variant="primary"
              onClick={async () => {
                if (!(await confirm({
                  title: t('connections.reconnectConfirm.title', { name: spec.label || connection.engine }),
                  message: connection.engine === SHAREPOINT_ENGINE
                    ? t('connections.reconnectConfirm.sharepoint')
                    : shared
                      ? t('connections.reconnectConfirm.shared')
                      : t('connections.reconnectConfirm.own'),
                  confirmLabel: t('connections.reconnect'),
                }))) return;
                onReconnect?.(connection, spec, { shared });
              }}
            >
              {t('connections.reconnect')}
            </Button>
          )}
        </ModalFooter>
      </Modal>
      {confirmModal}
    </>
  );
}

// ─── Composed view ───────────────────────────────────────────────────────

// One connection among all three lists, as the page keys its cards.
// A database by its id: two colleagues may each share a Postgres called "Sales".
export const connectionKey = (connection) => (
  connection.datasourceId != null ? `datasource-${connection.datasourceId}` : `${connection.engine}-${connection.name}`
);

// How long a connection just made glows on the page (the CSS animation's length).
const JUST_CONNECTED_MS = 3200;

const NO_CONNECTORS = [];

export default function CustomizeView({
  connectors: initialConnectors = NO_CONNECTORS,
  onConnectNew,
  /** Opens the cloud connect form against an existing database connection. */
  onEditDatasource,
  onReconnect,
  /** Called with the fresh connections array so App can update the sidebar badge + composer list. */
  onConnectionsSynced,
  agentLabel: agentLabelProp,
  /** `{engine, name}` of a connection whose settings to open on arrival; `onConnectionOpened` is called once tried. */
  openConnection,
  onConnectionOpened,
  /** Back from connecting one (ENG-5106): { known } names the connections
      there were before (connectionKey), { name } the one reconnected. Those
      it finds new glow for a moment, then `onHighlightDone`. */
  highlight = null,
  onHighlightDone,
}) {
  const { t } = useTranslation('library');
  const agentLabel = agentLabelProp ?? t('connections.theAgent');
  const [list, setList] = useState(Array.isArray(initialConnectors) ? initialConnectors : []);
  // Cloud database connections, kept apart from `list`. That array is the
  // OAuth one and every refresh of it replaces the whole thing, so merging
  // these into it would drop them the next time an OAuth sync ran.
  const [datasources, setDatasources] = useState([]);
  // Database connections other members share with the caller: read-only,
  // listed under "Shared with you", and never removed or edited from here.
  const [sharedDatasources, setSharedDatasources] = useState([]);
  // Whether the caller may share, as auth answers it; null hides every Share
  // button (sharing off, an older server, or auth could not say).
  const [sharing, setSharing] = useState(null);
  const [sharingDatasource, setSharingDatasource] = useState(null);
  // A member's custom API connections, cloud only, kept apart for the same reason.
  const [customConnections, setCustomConnections] = useState([]);
  const orgMode = useOrgMode();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('recent');
  const { view, setView, effectiveView } = useCollectionView('anton:connections-view');
  const [selectedConn, setSelectedConn] = useState(null);
  const [selectedDatasource, setSelectedDatasource] = useState(null);
  // Not alert(): it loses Windows focus the same way as window.confirm.
  const [deleteError, setDeleteError] = useState(null);
  const [sharePointEditing, setSharePointEditing] = useState(null);
  const searchRef = useRef(null);
  const onConnectionsSyncedRef = useRef(onConnectionsSynced);
  useInsertionEffect(() => {
    onConnectionsSyncedRef.current = onConnectionsSynced;
  });

  // Fetch fresh on every mount so connections made outside this view
  // (e.g. browser OAuth flow from the chat panel) are always visible.
  useEffect(() => {
    fetchDatasources()
      .then((data) => {
        const next = Array.isArray(data?.connections) ? data.connections : [];
        setList(next);
        onConnectionsSyncedRef.current?.(next);
      })
      .catch(() => {});
  }, []);

  // The list carries no gateway code, since auth stores a verdict and not a cause, so the
  // code a retry returned is kept per connection until the row changes. A new verdict moves only updated_at.
  const retryCodes = useRef(new Map());
  // Cloud only: the relay's routes answer 404 anywhere else by design.
  const refreshDatasources = useRef(() => {});
  useInsertionEffect(() => {
    refreshDatasources.current = () => {
      if (!orgMode) return Promise.resolve();
      // Apart, so a failure of either leaves the other's rows in place. The
      // shared read never throws: a server without it reads as none shared.
      return Promise.all([
        listDatasourceConnections()
          .then((rows) => setDatasources(toDatasourceRows(rows).map((row) => {
            const kept = retryCodes.current.get(row.datasourceId);
            const applies = kept && row.status === 'failed'
              && kept.revision === row.revision && kept.updatedAt === row.updatedAt;
            return applies ? { ...row, validationCode: kept.code } : row;
          })))
          .catch(() => {}),
        listSharedDatasourceConnections()
          .then(({ sharedWithYou, sharing: ability }) => {
            setSharedDatasources(toSharedDatasourceRows(sharedWithYou));
            setSharing(ability);
          }),
      ]);
    };
  });
  const refreshCustomConnections = useRef(() => {});
  useInsertionEffect(() => {
    refreshCustomConnections.current = () => {
      if (!orgMode) return Promise.resolve();
      return listCustomConnections()
        .then((rows) => setCustomConnections(toCustomConnectionRows(rows)))
        .catch(() => {});
    };
  });
  // Until both cloud lists have answered, an empty page may not be empty.
  const [cloudListsRead, setCloudListsRead] = useState(false);
  useEffect(() => {
    Promise.all([refreshDatasources.current(), refreshCustomConnections.current()])
      .then(() => setCloudListsRead(true));
  }, [orgMode]);
  // Connecting, editing or removing a database happens in the chat panel too,
  // and this page can be open while it does.
  useEffect(() => {
    const onChanged = () => {
      refreshDatasources.current();
      refreshCustomConnections.current();
    };
    window.addEventListener('anton:connections-changed', onChanged);
    return () => window.removeEventListener('anton:connections-changed', onChanged);
  }, []);
  // A row captured moments ago is still being checked, and this page is where
  // its result is meant to appear.
  usePendingDatasourceRefresh(datasources, () => refreshDatasources.current(), orgMode);

  // Keep local mirror in sync with prop changes — refresh after add /
  // remove flips the App-level state.
  const [seenConnectors, setSeenConnectors] = useState(initialConnectors);
  if (seenConnectors !== initialConnectors) {
    setSeenConnectors(initialConnectors);
    setList(Array.isArray(initialConnectors) ? initialConnectors : []);
  }

  const handleConnectNew = () => {
    // App.jsx's onConnectNew (handleStartConnectChat) opens the connector
    // picker; picking one there opens a chat task with a synthesized
    // greeting, and Anton drives the rest via request_credentials.
    // Required in practice now — there's no in-page fallback left, so a
    // caller that omits it gets a loud console error instead of a CTA
    // that silently does nothing.
    if (!onConnectNew) {
      diagnostic("renderer.cowork.views.CustomizeView", "ERROR", "connectors_customizeview_rendered_without_onconnectnew_the_connect_cta_has_no_effect", '[connectors] CustomizeView rendered without onConnectNew — the Connect CTA has no effect.');
      return;
    }
    // What is here now, so the one this connects stands out on the way back.
    onConnectNew({ known: [...list, ...datasources, ...customConnections].map(connectionKey) });
  };

  // A connection shared with the caller was not just connected by them.
  const isJustConnected = (connection) => !isSharedWithYouRow(connection) && Boolean(highlight) && (highlight.name
    ? connection.name === highlight.name && (!highlight.engine || connection.engine === highlight.engine)
    : Array.isArray(highlight.known) && !highlight.known.includes(connectionKey(connection)));

  // ⌘K focuses the search input.
  useCollectionShortcut(searchRef);

  // Auto-open the connect flow when the user lands here without any
  // connectors set up yet. Prevents the empty-state click ceremony
  // (page → "+ Connect" button → modal) for first-time users — the
  // modal appears immediately. Guarded by a ref so it fires once per
  // mount, and delayed slightly so a still-in-flight `fetchDatasources`
  // can populate `initialConnectors` first (avoids briefly opening the
  // modal for users who actually have connectors).
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (autoOpenedRef.current) return;
    const id = setTimeout(() => {
      if (autoOpenedRef.current) return;
      // Only auto-open when nothing is configured yet and there's an
      // actual handler to open — without onConnectNew, flipping the ref
      // here would permanently skip auto-open on this mount for nothing.
      // Not on the way back from connecting one (the page shows it), and
      // not before the cloud lists say whether there is any.
      if (highlight || (orgMode && !cloudListsRead)) return;
      if ((list || []).length + datasources.length + sharedDatasources.length + customConnections.length === 0
        && onConnectNew) {
        autoOpenedRef.current = true;
        handleConnectNew();
      }
    }, 200);
    return () => clearTimeout(id);
    // We intentionally only watch the lists so the auto-open can fire
    // after the prop sync updates the local mirror once the initial
    // fetch settles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, datasources, sharedDatasources, customConnections, cloudListsRead]);

  const handleRetryValidation = async (connection) => {
    const checked = await retryDatasourceValidation(connection.datasourceId);
    if (checked?.validation_code) {
      retryCodes.current.set(connection.datasourceId, {
        code: checked.validation_code,
        revision: checked.revision,
        updatedAt: checked.updated_at || checked.created_at || null,
      });
    } else {
      retryCodes.current.delete(connection.datasourceId);
    }
    await refreshDatasources.current();
  };

  // The card shows the mode too, so it changes with the panel without a re-fetch.
  const listRef = useRef(list);
  useInsertionEffect(() => {
    listRef.current = list;
  });
  const handleAccessModeChanged = (engine, name, accessMode) => {
    const next = listRef.current.map((c) => (c.engine === engine && c.name === name ? { ...c, access_mode: accessMode } : c));
    setList(next);
    onConnectionsSyncedRef.current?.(next);
  };

  /* Re-reads the list after a delete. Best effort: the connection is already
     gone, so a failed refresh must never turn the delete into a failure. */
  const syncAfterDelete = async () => {
    try {
      const fresh = await fetchDatasources();
      const next = Array.isArray(fresh?.connections) ? fresh.connections : [];
      setList(next);
      onConnectionsSyncedRef.current?.(next);
    } catch (e) {
      diagnostic("renderer.cowork.views.CustomizeView", "WARNING", "connectors_refresh_after_delete_failed", '[connectors] refresh after delete failed', e);
    }
    /* Project files' Context card holds its own Google Drive file list and has
       no other way to learn a connection just vanished (and with it, that
       connection's _picked_files grant). */
    window.dispatchEvent(new CustomEvent('anton:connections-changed'));
  };

  /* Removes a cloud database connection through the relay. Rejects on any
     failure, a 404 included, so the database panel's own dialog can say why. */
  const removeDatasourceConnection = async (connection) => {
    await deleteDatasourceConnection(connection.datasourceId);
    await refreshDatasources.current();
    window.dispatchEvent(new CustomEvent('anton:connections-changed'));
  };

  /* Resolves true once the connection is gone and false when the delete
     failed, after telling the person why; a caller that goes on to reconnect
     must stop on false. A 404 from the vault delete counts as gone; the relay
     delete of a database connection does not. On desktop, an OAuth or MCP
     connection resolves true once main's keychain:revoke handler
     (src/main/app.ts) ran: that handler always answers ok and doesn't report
     whether its vault delete succeeded. */
  const handleDelete = async (connection, savedDetail) => {
    try {
      // A database connection lives behind the relay, not the OAuth vault:
      // the OAuth delete route would not find it.
      if (isDatasourceRow(connection)) {
        await removeDatasourceConnection(connection);
        return true;
      }
      if (isCustomMcp(connection.engine)) {
        await disconnectCustomMcp(connection.name, () => deleteDatasource(connection.engine, connection.name));
        await syncAfterDelete();
        return true;
      }
      // A custom API connection is stored in auth, behind its own relay.
      if (isCustomConnectionRow(connection)) {
        await deleteCustomConnection(connection.connectionId);
        await refreshCustomConnections.current();
        window.dispatchEvent(new CustomEvent('anton:connections-changed'));
        return true;
      }
      // For builtin OAuth connections in Electron, keychain:revoke stops the
      // refresh loop, removes the keychain entry, and deletes the vault record.
      if (host.isElectron) {
        const detail = savedDetail || await fetchSavedConnection(connection.engine, connection.name).catch(() => null);
        const accountEmail = detail?.fields?.account_email;
        // 'mcp' (HubSpot, ENG-487) needs the same Electron-side cleanup as
        // browser_oauth_builtin — it's the only place holding the real
        // refresh_token, so skipping this for 'mcp' would leave a stale
        // keychain entry and an orphaned refresh-loop interval behind after
        // "disconnect". Live-tested miss, same class as the other hardcoded
        // 'browser_oauth_builtin' checks found and fixed in app.ts.
        if ((detail?.method === 'browser_oauth_builtin' || detail?.method === 'mcp') && accountEmail) {
          await host.keychainRevoke(connection.engine, connection.name, accountEmail);
          await syncAfterDelete();
          return true;
        }
      }
      try {
        await deleteDatasource(connection.engine, connection.name);
      } catch (e) {
        /* A 404 means someone already removed it, from another tab or, on a
           shared vault, another person. That is the outcome asked for. */
        if (e?.status !== 404) throw e;
      }
    } catch (e) {
      diagnostic("renderer.cowork.views.CustomizeView", "ERROR", "connectors_delete_failed", '[connectors] delete failed', e);
      setDeleteError(String(e?.message || e));
      return false;
    }
    await syncAfterDelete();
    return true;
  };

  // A custom API connection has no details to manage: delete it and connect again.
  const modifyHandler = (connection) => {
    if (isCustomConnectionRow(connection)) return undefined;
    return isDatasourceRow(connection) ? setSelectedDatasource : setSelectedConn;
  };

  // Opens the requested connection's panel; App clears the request through
  // onConnectionOpened, so a later visit to this page does not reopen it.
  const openRequested = useEffectEvent((request) => {
    const match = [...(list || []), ...datasources]
      .find((c) => c.engine === request.engine && c.name === request.name);
    const open = match ? modifyHandler(match) : undefined;
    if (open) open(match);
    onConnectionOpened?.();
  });
  useEffect(() => {
    if (openConnection) openRequested(openConnection);
  }, [openConnection]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    // One grid: the OAuth connections this page has always shown, plus the
    // cloud database ones. They are separate state (see above) and joined only
    // for display, search and sort.
    const all = [...(list || []), ...datasources, ...customConnections, ...sharedDatasources];
    let out = all.map((connection) => ({ connection, identity: connectionIdentity(connection) }));
    if (q) {
      out = out.filter(({ connection, identity }) =>
        [connection.name, connection.engine, identity.title, identity.subtitle]
          .some((value) => (value || '').toLowerCase().includes(q)),
      );
    }
    out.sort((a, b) => {
      switch (sort) {
        case 'name':   return a.identity.title.localeCompare(b.identity.title)
          || a.identity.subtitle.localeCompare(b.identity.subtitle);
        case 'engine': return (a.connection.engine || '').localeCompare(b.connection.engine || '');
        case 'recent':
        default: {
          const ta = Date.parse(a.connection.updated_at || a.connection.updatedAt || '') || 0;
          const tb = Date.parse(b.connection.updated_at || b.connection.updatedAt || '') || 0;
          return tb - ta;
        }
      }
    });
    return out.map(({ connection }) => connection);
  }, [list, datasources, customConnections, sharedDatasources, search, sort]);

  const total = list.length + datasources.length + customConnections.length + sharedDatasources.length;
  /* "Yours" and "Shared with you" only once something is shared with the
     caller; with sharing off, or nothing shared, the page is one grid as before. */
  const sections = useMemo(
    () => (sharedDatasources.length > 0 ? groupConnectionsBySection(visible) : null),
    [sharedDatasources.length, visible],
  );
  // Asked only while a pill can show, so a page without sharing asks MindsHub nothing.
  const orgName = useSharingOrgName(sharedDatasources.length > 0 || datasources.some((row) => row.audience));
  // What sharing adds to one card: the Share button. An owner who may no longer
  // share keeps it on what they already share, to take the share back.
  const sharedByYou = (c) => datasourceAudienceChoice(c) === AUDIENCE_CHOICE.ORG
    || datasourceAudienceChoice(c) === AUDIENCE_CHOICE.SPECIFIC;
  const sharingProps = (c) => (isDatasourceRow(c) && !isSharedWithYouRow(c) ? {
    onShare: sharing && (sharing.can_share || sharedByYou(c)) ? setSharingDatasource : undefined,
  } : {});
  const renderCard = (c) => (
    <ConnectionCard key={connectionKey(c)} connection={c} justConnected={isJustConnected(c)} onDelete={handleDelete} onModify={modifyHandler(c)} orgName={orgName} {...sharingProps(c)} />
  );
  const renderRow = (c) => (
    <ConnectionRow key={connectionKey(c)} connection={c} justConnected={isJustConnected(c)} onDelete={handleDelete} onModify={modifyHandler(c)} orgName={orgName} {...sharingProps(c)} />
  );

  // The glow runs its length from when the connection shows, which can be a
  // moment after the page (the cloud lists load on their own). App's
  // `onHighlightDone` is stable, so it runs once.
  const glowing = visible.some(isJustConnected);
  useEffect(() => {
    if (!glowing || !onHighlightDone) return undefined;
    const id = setTimeout(onHighlightDone, JUST_CONNECTED_MS);
    return () => clearTimeout(id);
  }, [glowing, onHighlightDone]);

  return (
    // Background intentionally omitted so the gravity-field canvas
    // painted behind the React root shows through.
    <div className="scroll-clean flex flex-1 flex-col overflow-y-auto">
      <PageHeader
        title={t('connections.title')}
        subtitle={t('connections.subtitle', { agent: agentLabel })}
        actions={<ConnectButton onClick={handleConnectNew} />}
      />


      {total > 0 && (
        <FilterRow
          search={
            <SearchInput
              value={search}
              onChange={setSearch}
              inputRef={searchRef}
              placeholder={t('connections.searchPlaceholder')}
            />
          }
          sort={<SortPill value={sort} onChange={setSort} options={SORT_OPTIONS.map(({ labelKey, ...o }) => ({ ...o, label: t(labelKey) }))} />}
          view={<ViewToggle value={view} onValueChange={setView} />}
          counts={
            <ConnectionsCounts search={search} total={total} filtered={visible.length} />
          }
        />
      )}

      <CollectionState
        total={total}
        shown={visible.length}
        query={search}
        onClear={() => setSearch('')}
        empty={{
          icon: Ico.link(20),
          title: t('connections.empty.title'),
          description: t('connections.empty.description', { agent: agentLabel }),
          action: { label: t('connections.empty.action'), onClick: handleConnectNew },
          className: 'mx-8 max-sm:mx-3.5 mb-8',
        }}
      >
        {effectiveView === 'grid' ? (
          sections ? (
            <div className="flex flex-col gap-6 px-8 max-sm:px-3.5 pb-[60px]">
              {sections.map((section) => (
                <section key={section.id} aria-label={section.title} className="flex flex-col gap-3">
                  <div className="flex items-center gap-2 font-body text-[13px] font-semibold text-ink">
                    <SharingSectionTitle section={section} />
                    <span className="font-normal text-ink-4" data-testid="section-count">{section.connections.length}</span>
                  </div>
                  <CardGrid>{section.connections.map(renderCard)}</CardGrid>
                </section>
              ))}
            </div>
          ) : (
            <CardGrid className="px-8 max-sm:px-3.5 pb-[60px]">
              {visible.map(renderCard)}
            </CardGrid>
          )
        ) : (
          sections ? (
            <div className="mx-8 max-sm:mx-3.5 mb-[60px] flex flex-col gap-6">
              {sections.map((section) => (
                <ListGroup
                  key={section.id}
                  aria-label={section.title}
                  title={<SharingSectionTitle section={section} />}
                  description={<span data-testid="section-count">{section.connections.length}</span>}
                >
                  {section.connections.map(renderRow)}
                </ListGroup>
              ))}
            </div>
          ) : (
            <ListGroup className="mx-8 max-sm:mx-3.5 mb-[60px]">
              {visible.map(renderRow)}
            </ListGroup>
          )
        )}
      </CollectionState>

      {selectedDatasource && (
        <DatasourceDetailPanel
          connection={selectedDatasource}
          orgName={orgName}
          onClose={() => setSelectedDatasource(null)}
          onRetry={async (connection) => {
            await handleRetryValidation(connection);
            setSelectedDatasource(null);
          }}
          onRemove={async (connection) => {
            await removeDatasourceConnection(connection);
            setSelectedDatasource(null);
          }}
          onEdit={(connection) => {
            setSelectedDatasource(null);
            // The relay requires the password on every edit and nothing here
            // can pre-fill it, so an edit re-opens the connect form — carrying
            // the connection, so the form patches that one instead of creating
            // a second connection under a new name.
            onEditDatasource?.(connection);
          }}
        />
      )}
      {sharingDatasource && sharing && (
        <DatasourceShareDialog
          connection={sharingDatasource}
          orgName={orgName}
          canWiden={sharing.can_share === true}
          onClose={() => setSharingDatasource(null)}
          onShared={() => {
            setSharingDatasource(null);
            void refreshDatasources.current();
          }}
        />
      )}
      <Modal
        open={deleteError != null}
        onClose={() => setDeleteError(null)}
        size="sm"
        width="min(420px, 92vw)"
        labelledBy="disconnect-error-title"
      >
        <ModalHeader id="disconnect-error-title" title={t('connections.disconnectFailed')} />
        <ModalBody>
          <div className="s-body">{deleteError}</div>
        </ModalBody>
        <ModalFooter>
          <Button variant="primary" onClick={() => setDeleteError(null)} autoFocus>{t('connections.ok')}</Button>
        </ModalFooter>
      </Modal>

      {selectedConn && (
        <ConnectionDetailPanel
          connection={selectedConn}
          onClose={() => setSelectedConn(null)}
          onDisconnect={(conn) => handleDelete(conn)}
          onEditSharePoint={(conn) => setSharePointEditing(conn.name)}
          onAccessModeChanged={handleAccessModeChanged}
          onReconnect={async (conn, spec, { shared = false } = {}) => {
            // SharePoint is edited in place: its key is checked before it
            // replaces the stored one, so nothing is deleted first.
            if (conn.engine === SHAREPOINT_ENGINE) {
              setSharePointEditing(conn.name);
              return;
            }
            /* The creator's own shared connection is never deleted first:
               everyone it's shared with would lose it, and cowork-server
               refuses a new connection under the name the operator still shares
               (STILL_SHARED_CONNECTION_REFUSAL in
               cowork/services/connectors/layered_vault.py). Connecting the same
               account again updates it in place, so its name rides along: a
               connector with no identity field would otherwise derive a fresh
               random slug and save a second, private connection. Otherwise a
               failed delete leaves the old connection in place, so don't start
               a new connect flow for it; the panel stays open. A connection
               that is already gone counts as deleted. */
            if (!shared && !await handleDelete(conn)) return;
            setSelectedConn(null);
            onReconnect?.(spec, shared ? { existingName: conn.name } : {});
          }}
        />
      )}

      <SharePointSetupModal
        open={sharePointEditing !== null}
        name={sharePointEditing}
        onClose={() => setSharePointEditing(null)}
        onSaved={() => {
          setSharePointEditing(null);
          setSelectedConn(null);
          void syncAfterDelete();
        }}
      />
    </div>
  );
}
