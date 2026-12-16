// Connector picker — modal panel surfaced when the user clicks
// "Connect". Lists the predefined connectors from the server (each
// .json in server/connectors/) with a search box at the top.
//
// Selection emits the picked connector summary up to the host;
// rendering the form spec is the host's responsibility (next step
// will wire that to DataVaultForm).
//
// Search is client-side fuzzy match for now (label / aliases /
// keywords / category / description). When the registry grows we
// can switch to /connectors/match for the natural-language path.

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import Ico from '../Icons';
import { fetchCanBuildCustomConnector, fetchConnectors } from '../../api';
import { host } from '../../../platform/host';
import { desktopDownloadUrl } from '../../lib/desktopOffer';
import { trackDesktopOfferDownloadClicked } from '../../lib/analytics';
import { useOrgMode } from '../../../lib/orgMode';
import { connectorInitials } from '../../lib/connectionIdentity';
import { PLATFORM_UI } from '../../../lib/deployment';
import { Info } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { Card } from '../ui/Card';
import { Modal, ModalBody, ModalHeader, ModalToolbar } from '../ui/Modal';
import { Alert, Badge, EmptyState, Select, Tooltip } from '../ui';
import i18n, { useTranslation } from '../../../lib/i18n';
import { publicAsset } from '../../../lib/publicAsset';
import { useBreakpoint } from '../../hooks/useBreakpoint';

// Category → fallback Ico name when a connector doesn't ship its own
// flat icon. Keep this map small and obvious; "other" → generic puzzle.
const CATEGORY_ICON = {
  communication: 'mail',
  data:          'database',
  storage:       'folder',
  webapp:        'globe',
  developer:     'code',
};

// Render order for category sections in the picker; display names live in
// the library catalog under connectorPicker.category.<key>.
// Order is GTM-flow-coherent: top of the funnel down to ops/data.
// Categories not in this list fall to the bottom under "Other"
// (alphabetical), so a new category in the JSONs doesn't disappear.
const CATEGORY_ORDER = [
  // GTM funnel — top to bottom
  'crm',
  'sales-engagement',
  'enrichment',
  'marketing',
  'analytics',
  'ads',
  'support',
  'customer-success',
  'revenue-intel',
  // Cross-functional
  'communication',
  'productivity',
  'scheduling',
  'forms',
  'documents',
  // Finance & people
  'billing',
  'accounting',
  'hr',
  'files',
  // Operations
  'mobility',
  'logistics',
  // Agent capabilities — APIs that extend what AI can DO
  'ai',
  'web-search',
  'maps',
  'public-data',
  // Tech / infra
  'engineering',
  'observability',
  'database',
  'vector-db',
  'data',
  'cloud',
];
const CATEGORY_INDEX = Object.fromEntries(CATEGORY_ORDER.map((k, i) => [k, i]));

function groupByCategory(connectors) {
  const groups = new Map();
  for (const c of connectors) {
    const key = c.category || 'other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  // Within a group: alphabetical by label.
  for (const list of groups.values()) {
    list.sort((a, b) => (a.label || '').localeCompare(b.label || ''));
  }
  // Across groups: known order first, unknown groups alphabetical at the end.
  const entries = Array.from(groups.entries());
  entries.sort(([a], [b]) => {
    const ai = a in CATEGORY_INDEX ? CATEGORY_INDEX[a] : 999;
    const bi = b in CATEGORY_INDEX ? CATEGORY_INDEX[b] : 999;
    if (ai !== bi) return ai - bi;
    return a.localeCompare(b);
  });
  return entries;
}

function categoryLabel(key) {
  if (key in CATEGORY_INDEX) return i18n.t(`connectorPicker.category.${key}`, { ns: 'library' });
  return key && key !== 'other'
    ? key.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    : i18n.t('connectorPicker.category.other', { ns: 'library' });
}

function iconFor(connector) {
  const name = connector.logo
    || CATEGORY_ICON[connector.category]
    || 'database';
  return Ico[name] || Ico.database;
}

function ConnectorLogo({ connector, size = 22 }) {
  if (connector.custom && !connector.logo_url && !connector.logo) {
    return (
      <span aria-hidden="true" className="font-[family-name:var(--font-display)] font-semibold text-[13px] leading-none">
        {connectorInitials(connector.label || connector.id)}
      </span>
    );
  }
  if (connector.logo_url) {
    return (
      <img
        src={publicAsset(connector.logo_url)}
        alt=""
        className="object-contain"
        style={{ width: size, height: size }}
      />
    );
  }
  return iconFor(connector)(size);
}

// memo: `filtered` changes on every search keystroke, so the .map recreates
// every tile element — memo skips tiles whose connector didn't change.
const ConnectorTile = memo(function ConnectorTile({ connector, onPick }) {
  const { t } = useTranslation('library');
  return (
    <Card
      as="button"
      interactive
      padding="cozy"
      onClick={() => onPick?.(connector)}
      className="flex items-start gap-3"
    >
      <span
        className="inline-grid place-items-center w-[40px] h-[40px] rounded-card-row bg-surface-2 shrink-0"
        style={{ color: connector.logo_color || 'var(--ink-3)' }}
      >
        <ConnectorLogo connector={connector} size={22} />
      </span>
      <div className="min-w-0 flex flex-col gap-1">
        <span className="flex items-center gap-1.5 min-w-0">
          <span className="font-[family-name:var(--font-display)] font-semibold text-base text-ink tracking-[0] truncate">{connector.label || connector.id}</span>
          {connector.custom && <Badge variant="accent" size="xs" className="shrink-0">{t('connectionCard.custom')}</Badge>}
          {connector.bot && <Badge variant="muted" size="xs" className="shrink-0">{t('connectorPicker.bot')}</Badge>}
          {/* Spec-driven, not per-connector code: any connector that sets
              `notice` in its JSON gets the badge, and one that doesn't gets
              no extra markup at all. */}
          {connector.notice && (
            <Tooltip content={connector.notice}>
              <span className="shrink-0 inline-flex items-center text-ink-4">
                <Icon of={Info} size={14} />
                {/* Lucide marks the glyph aria-hidden, and the tooltip is
                    hover-only: the badge is deliberately not focusable (it
                    sits inside the tile's own <button>, where a second tab
                    stop would be invalid markup and a nuisance), and Base UI
                    only wires aria-describedby once the popup opens. Without
                    this the notice would reach sighted mouse users only. */}
                <span className="sr-only">{connector.notice}</span>
              </span>
            </Tooltip>
          )}
        </span>
        {connector.description && (
          <span className="font-[family-name:var(--font-body)] text-sm text-ink-3 leading-[1.4]">{connector.description}</span>
        )}
      </div>
    </Card>
  );
});

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-[10px]';
const SECTION_HEADING = 'section-label pt-1 px-0.5 pb-2';

// One titled grid of tiles. `count` is rendered beside the title when given
// (the Featured section deliberately omits it).
function ConnectorSection({ title, count, connectors, onPick, className = 'mb-[18px]' }) {
  if (!connectors.length) return null;
  return (
    <div className={className}>
      <div className={SECTION_HEADING}>
        {title}
        {count != null && (
          <span className="ml-2 font-medium text-ink-4 text-xs tracking-[0] normal-case">
            {count}
          </span>
        )}
      </div>
      <div className={GRID}>
        {connectors.map((c) => (
          <ConnectorTile key={c.id} connector={c} onPick={onPick} />
        ))}
      </div>
    </div>
  );
}

// Cloud only. These connectors come back flagged `cloud_available: false`;
// they're listed rather than hidden so the directory shows the real catalogue,
// and picking one opens the download-the-desktop-app modal instead of a form.

// Its counterpart: what this deployment can actually connect right now. Named
// for the deployment rather than "Featured" because on cloud it isn't a curated
// subset — it is the whole of what works here.

// Above this many, the cloud side groups by category instead of showing one
// flat block. The flat block was right while cloud ran a handful of OAuth
// connectors of one kind; databases add a second kind, and a mixed list is
// what makes a growing set hard to sort through. Below it, sections would
// hold a tile each, which reads worse than no sections at all.
const CLOUD_GROUPING_THRESHOLD = 5;

// Always last in the list, for people who browse instead of searching. It
// carries no query: Anton asks which system to connect.
function BuildCustomTile({ onBuildCustom }) {
  const { t } = useTranslation('library');
  return (
    <Card
      as="button"
      interactive
      padding="cozy"
      onClick={() => onBuildCustom('')}
      className="flex items-start gap-3"
    >
      <span className="inline-grid place-items-center w-[40px] h-[40px] rounded-card-row bg-surface-2 shrink-0 text-ink-3">
        {Ico.plus(20)}
      </span>
      <div className="min-w-0 flex flex-col gap-1">
        <span className="font-[family-name:var(--font-display)] font-semibold text-base text-ink tracking-[0]">{t('connectorPicker.buildCustom')}</span>
        <span className="font-[family-name:var(--font-body)] text-sm text-ink-3 leading-[1.4]">{t('connectorPicker.buildCustomDescription')}</span>
      </div>
    </Card>
  );
}

// Desktop only, beside the build tile: a remote MCP server the user names by URL.
function AddMcpUrlTile({ onAddMcpUrl }) {
  const { t } = useTranslation('library');
  return (
    <Card
      as="button"
      interactive
      padding="cozy"
      onClick={() => onAddMcpUrl()}
      className="flex items-start gap-3"
    >
      <span className="inline-grid place-items-center w-[40px] h-[40px] rounded-card-row bg-surface-2 shrink-0 text-ink-3">
        {Ico.plus(20)}
      </span>
      <div className="min-w-0 flex flex-col gap-1">
        <span className="font-[family-name:var(--font-display)] font-semibold text-base text-ink tracking-[0]">{t('connectorPicker.addMcpUrl')}</span>
        <span className="font-[family-name:var(--font-body)] text-sm text-ink-3 leading-[1.4]">{t('connectorPicker.addMcpUrlDescription')}</span>
      </div>
    </Card>
  );
}

// The member's own template for a connector cloud doesn't offer: cowork-server
// gives it the built-in's id plus `_custom` (custom_id_for).
export function customMatchFor(connectors, connector) {
  if (!connector?.id) return null;
  const id = `${connector.id}_custom`;
  return (connectors || []).find((c) => c?.custom && c.id === id) || null;
}

// Substring match across the metadata a user sees: label, description,
// category and aliases. `q` is already lowercased.
function matchesSearch(connector, q) {
  if (!q) return true;
  const hay = [
    connector.label,
    connector.description,
    connector.category,
    ...(connector.aliases || []),
  ].filter(Boolean).join(' ').toLowerCase();
  return hay.includes(q);
}

// `onBuildCustom(query)` starts an Anton task that builds a connector. The
// entry points show only where the server says one would be kept (one
// person's own scope), and never in org mode.
export default function ConnectorPicker({ open, onPick, onDesktopOnly, onClose, onBuildCustom, onAddMcpUrl }) {
  const { t } = useTranslation('library');
  const orgMode = useOrgMode();
  const [connectors, setConnectors] = useState([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Category filter + sort. `category === 'all'` is the inclusive
  // option (default); sort `default` keeps the curated category
  // grouping, sort `name` flattens to a single alphabetical list.
  const [category, setCategory] = useState('all');
  const [sortBy, setSortBy] = useState('default');
  const inputRef = useRef(null);

  // Load + reset on each open. Cheap call (cached server-side); we
  // refetch in case new JSONs were dropped in during dev.
  // Starts null, so a picker that mounts open shows its loading state too.
  const openFor = open ? `open:${orgMode}` : 'closed';
  const [loadedFor, setLoadedFor] = useState(null);
  if (loadedFor !== openFor) {
    setLoadedFor(openFor);
    if (open) {
      setLoading(true);
      setError('');
      setQuery('');
      setCategory('all');
      setSortBy('default');
    }
  }
  useEffect(() => {
    if (!open) return;
    // Cloud: also pull what only the desktop app can run, so the directory
    // can list it under the desktop-only section. Desktop already gets everything.
    fetchConnectors({ includeUnavailable: PLATFORM_UI && orgMode })
      .then((list) => setConnectors(Array.isArray(list)
        ? list.filter((connector) => PLATFORM_UI || connector.cloud_available !== false)
        : []))
      .catch((e) => setError(e?.message || i18n.t('connectorPicker.loadFailed', { ns: 'library' })))
      .finally(() => setLoading(false));
  }, [open, orgMode]);

  // The server says whether a custom connector built here would be kept: in
  // one person's own scope, and in org mode while members may build their own
  // templates. Hidden until it answers, so it never flashes, and asked again
  // on each open.
  const offersBuild = Boolean(onBuildCustom);
  const [buildAllowed, setBuildAllowed] = useState(false);
  useEffect(() => {
    if (!open || !offersBuild) return undefined;
    let live = true;
    fetchCanBuildCustomConnector().then((allowed) => {
      if (live) setBuildAllowed(allowed);
    });
    return () => {
      live = false;
      // The picker stays mounted while closed; the next open starts hidden.
      setBuildAllowed(false);
    };
  }, [open, offersBuild]);

  // The host says whether custom MCP servers can be added here: on desktop main,
  // on the web cowork-server's config. Asked on each open, hidden until it answers.
  // Desktop keeps them out of org mode, where its server refuses them. The mobile
  // app's webview opens no sign-in pop-up, so it offers none.
  const offersMcpUrl = Boolean(onAddMcpUrl) && (host.isWeb || !orgMode) && !host.isMobileShell;
  const [mcpUrlAllowed, setMcpUrlAllowed] = useState(false);
  useEffect(() => {
    if (!open || !offersMcpUrl || typeof host.customMcpAvailable !== 'function') return undefined;
    let live = true;
    host.customMcpAvailable().then((available) => {
      if (live) setMcpUrlAllowed(available === true);
    }).catch(() => {
      if (live) setMcpUrlAllowed(false);
    });
    return () => {
      live = false;
      setMcpUrlAllowed(false);
    };
  }, [open, offersMcpUrl]);

  // Auto-focus the search input when the picker opens. Not on a phone, where
  // the keyboard would come up over the list before anyone asked to search.
  const { isMobile: phone } = useBreakpoint();
  useEffect(() => {
    if (!open || phone) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open, phone]);

  // Esc-to-close + portal + body-scroll lock all live in <Modal>.

  // Distinct categories present in the loaded list — drives the
  // Filter-by dropdown. Order: explicit CATEGORY_ORDER first, then
  // anything else alphabetical (mirrors groupByCategory's logic).
  const availableCategories = useMemo(() => {
    const seen = new Set(connectors.map((c) => c.category || 'other').filter(Boolean));
    const known = CATEGORY_ORDER.filter((k) => seen.has(k));
    const others = Array.from(seen).filter((k) => !(k in CATEGORY_INDEX)).sort();
    return [...known, ...others];
  }, [connectors]);

  // Client-side filter. Substring match across the visible metadata
  // — label / description / aliases / category — plus the explicit
  // category dropdown.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return connectors.filter((c) => matchesSearch(c, q)
      && (category === 'all' || (c.category || 'other') === category));
  }, [connectors, query, category]);

  // Whether the search matches anything in any category: a match hidden only by
  // the category filter is not a reason to build a duplicate connector.
  const queryMatchesAny = useMemo(() => {
    const q = query.trim().toLowerCase();
    return connectors.some((c) => matchesSearch(c, q));
  }, [connectors, query]);

  // Desktop-only connectors are flagged by the server (cloud mode only).
  // A server that doesn't send the flag leaves `available` as the whole list,
  // so desktop and older cloud deployments render exactly as before.
  const { available, desktopOnly } = useMemo(() => {
    const a = [];
    const d = [];
    for (const c of filtered) (c.cloud_available === false ? d : a).push(c);
    d.sort((x, y) => (x.label || x.id).localeCompare(y.label || y.id));
    return { available: a, desktopOnly: d };
  }, [filtered]);

  const canBuildCustom = offersBuild && buildAllowed;
  const canAddMcpUrl = offersMcpUrl && mcpUrlAllowed;
  const trimmedQuery = query.trim();
  const offerBuildForQuery = canBuildCustom && Boolean(trimmedQuery) && !queryMatchesAny;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      labelledBy="connector-picker-title"
    >
        <ModalHeader id="connector-picker-title" title={t('connectorPicker.title')} onClose={onClose} />
        {/* Search, then filter/sort, then the cloud note — pinned above
            the scrolling grid as one "narrow my results" cluster. */}
        <ModalToolbar style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, padding: '12px 16px' }}>
        <div className="flex items-center gap-[10px]">
          <label className="focus-within-ring flex-1 inline-flex items-center gap-2 py-2 px-[11px] rounded-card-row bg-surface-2 border border-solid border-line">
            <span className="inline-flex text-ink-3 shrink-0">
              {Ico.search(14)}
            </span>
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('connectorPicker.searchPlaceholder')}
              aria-label={t('connectorPicker.searchAriaLabel')}
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              // outline-none, not outline-0: `outline-0` just zeroes the
              // width, and the UA focus ring uses outline-style:auto whose
              // width the browser controls — so it kept painting a second,
              // inner ring inside the wrapper's .focus-within-ring.
              // 16px on a phone: iOS zooms the page into a smaller field.
              className="flex-1 min-w-0 border-0 outline-none bg-transparent font-[family-name:var(--font-body)] text-[13.5px] max-sm:text-[16px] text-ink"
              enterKeyHint="search"
            />
          </label>
        </div>
        {/* One row on a phone too, scrolling sideways if it must, so the
            list starts higher. */}
        <div className="flex items-center gap-2 flex-wrap max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:[scrollbar-width:none]">
          <Select
            variant="pill"
            label={t('connectorPicker.filterBy')}
            value={category}
            onValueChange={setCategory}
            // "All categories" sits at the top, then a hairline
            // separator, then every category in alphabetical order
            // by display label. Drop-down ordering is decoupled from
            // the GTM-curated `availableCategories` order — that one
            // still drives section ordering inside the body.
            options={[
              { value: 'all', label: t('connectorPicker.allCategories') },
              { separator: true },
              ...[...availableCategories]
                .map((cat) => ({ value: cat, label: categoryLabel(cat) }))
                .sort((a, b) => a.label.localeCompare(b.label)),
            ]}
          />
          <Select
            variant="pill"
            label={t('connectorPicker.sortBy')}
            value={sortBy}
            onValueChange={setSortBy}
            options={[
              { value: 'default', label: t('connectorPicker.byCategory') },
              { value: 'name',    label: t('connectorPicker.byName') },
            ]}
          />
        </div>

        {/* The server scopes the /connectors/specs/ response to what this
            deployment can actually run, and the desktop-only catalogue is
            listed below under its own heading. This note points at where the
            rest of them work; it does no filtering of its own, and it says
            "the rest" rather than "all", because what runs here is no longer
            a token subset. */}
        {PLATFORM_UI && orgMode && desktopOnly.length > 0 && (
          <div>
            <Alert variant="info">
              {t('connectorPicker.cloudNote.before')}{' '}
              {host.isMobileShell ? t('connectorPicker.cloudNote.link') : (<button
                type="button"
                onClick={() => {
                  trackDesktopOfferDownloadClicked({ feature: 'connector', entry: 'connector_note' });
                  host.openExternal(desktopDownloadUrl('connector'));
                }}
                className="font-medium underline underline-offset-2 bg-transparent border-0 p-0 cursor-pointer text-inherit [font:inherit]"
              >
                {t('connectorPicker.cloudNote.link')}
              </button>)}
              {t('connectorPicker.cloudNote.after')}
            </Alert>
          </div>
        )}

        </ModalToolbar>

        {/* Grid of connector tiles on surface-2 so tiles (on --surface)
            sit forward against a quieter base. */}
        <ModalBody padding="24px 16px 16px" background="var(--surface-2)">
          {loading && (
            <div className="p-3 text-ink-3 text-[13px]">
              {t('connectorPicker.loading')}
            </div>
          )}
          {error && (
            <div className="p-3 text-danger text-[13px]">
              {error}
            </div>
          )}
          {!loading && !error && filtered.length === 0 && (offerBuildForQuery ? (
            <EmptyState
              icon={Ico.search(20)}
              title={t('connectorPicker.noMatchQuery', { query: trimmedQuery })}
              description={t('connectorPicker.buildDescription')}
              action={{
                label: <span className="truncate">{t('connectorPicker.buildFor', { query: trimmedQuery })}</span>,
                onClick: () => onBuildCustom(trimmedQuery),
                primary: true,
                className: 'max-w-full',
              }}
            />
          ) : (
            <div className="p-3 text-ink-3 text-[13px]">
              {query && queryMatchesAny && category !== 'all'
                ? <>{t('connectorPicker.noMatchInCategory.before')}<strong>“{query}”</strong>{t('connectorPicker.noMatchInCategory.after')}</>
                : query
                  ? <>{t('connectorPicker.noMatch.before')}<strong>“{query}”</strong>{t('connectorPicker.noMatch.after')}</>
                  : t('connectorPicker.noneAvailable')}
            </div>
          ))}
          {/* First, so a member who doesn't find their system sees the way to add it without scrolling. */}
          {(canBuildCustom || canAddMcpUrl) && !loading && !error && !(trimmedQuery && filtered.length === 0) && (
            <div className={`${GRID} mb-6`}>
              {canBuildCustom && <BuildCustomTile onBuildCustom={onBuildCustom} />}
              {canAddMcpUrl && <AddMcpUrlTile onAddMcpUrl={onAddMcpUrl} />}
            </div>
          )}
          {/* Body — two modes:
                • sortBy=default → Featured section first (when not
                  searching/filtering), then category sections.
                • sortBy=name    → single flat grid sorted A–Z.
              The search/category filter shrinks `filtered` first, so
              both modes operate on the same already-narrowed list. */}
          {sortBy === 'name' ? (
            <div className={GRID}>
              {[...available]
                .sort((a, b) => (a.label || a.id).localeCompare(b.label || b.id))
                .map((c) => (
                  <ConnectorTile key={c.id} connector={c} onPick={onPick} />
                ))}
            </div>
          ) : orgMode && available.length <= CLOUD_GROUPING_THRESHOLD ? (
            // Few enough to read at a glance: one block, no sections holding a
            // tile each. The desktop catalogue below gives the directory its body.
            <ConnectorSection
              title={PLATFORM_UI ? t('connectorPicker.cloudAvailable') : t('connectorPicker.available')}
              connectors={available}
              onPick={onPick}
              className="mb-6"
            />
          ) : orgMode ? (
            // Enough to sort through: the same category sections desktop uses,
            // without Featured, which on cloud would duplicate tiles out of a
            // set small enough to see whole.
            groupByCategory(available).map(([cat, list]) => (
              <ConnectorSection
                key={cat}
                title={categoryLabel(cat)}
                count={list.length}
                connectors={list}
                onPick={onPick}
              />
            ))
          ) : (
            // Desktop: Featured on top, then every category. A featured
            // connector intentionally appears in both — with ~213 connectors
            // Featured reads as a shortcut, not a duplicate.
            <>
              {category === 'all' && !query.trim() && (
                <ConnectorSection
                  title={t('connectorPicker.featured')}
                  connectors={available.filter((c) => c.featured)}
                  onPick={onPick}
                  className="mb-6"
                />
              )}
              {groupByCategory(available).map(([cat, list]) => (
                <ConnectorSection
                  key={cat}
                  title={categoryLabel(cat)}
                  count={list.length}
                  connectors={list}
                  onPick={onPick}
                />
              ))}
            </>
          )}
          {PLATFORM_UI && <ConnectorSection
            title={t('connectorPicker.desktopOnly')}
            count={desktopOnly.length}
            connectors={desktopOnly}
            onPick={(connector) => onDesktopOnly?.(connector, {
              customMatch: customMatchFor(connectors, connector),
              // Only a key or token API can be stood in for by a custom connector.
              canBuild: canBuildCustom && Boolean(connector?.api_key),
            })}
          />}
        </ModalBody>
    </Modal>
  );
}
