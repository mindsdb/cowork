// `<ConnectionCard>` / `<ConnectionRow>` — one connected app as a grid card or
// a list row, built from one set of collection-kit slots, so the view toggle
// changes layout, not content.

import { useState } from 'react';
import { Badge, Button } from '../ui';
import { ItemCard, ListItem } from '../collection';
import { OverflowMenu } from '../OverflowMenu';
import { connectionIdentity, connectorInitials, humanLabel, isLegacyEngine } from '../../lib/connectionIdentity';
import { datasourceAudienceChoice, isDatasourceRow } from '../../lib/datasourceConnectionRows';
import { SHARED_KIND } from '../../lib/orgSharing';
import { AccessTag } from '../AccessTag';
import { isCustomMcp } from '../../lib/customMcp';
import { useConfirm } from '../ConfirmModal';
import Ico from '../Icons';
import i18n, { useTranslation } from '../../../lib/i18n';
import { publicAsset } from '../../../lib/publicAsset';

const ACCESS_LABEL_KEYS = {
  read: 'skillCard.readOnly',
  write: 'connections.toolAccess.write',
  none: 'connections.toolAccess.none',
};

export function ConnectionLogo({ engine, label, custom, logoColor, size = 24 }) {
  const [failed, setFailed] = useState(null);
  const box = { width: size, height: size };
  if (custom) {
    return (
      <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center text-13 font-semibold" style={{ ...box, color: logoColor || 'var(--ink-2)' }}>
        {connectorInitials(label)}
      </span>
    );
  }
  // Reuse public assets without emitting a second, hashed copy. Only safe
  // connector IDs can form a local path; missing logos fall back to an initial.
  const src = /^[a-z0-9_]+$/.test(engine) ? publicAsset(`logos/${engine}.svg`) : null;
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center text-sm font-semibold text-ink-2" style={box}>
      {src && failed !== src
        ? <img src={src} alt="" className="object-contain dark:brightness-0 dark:invert" style={box} onError={() => setFailed(src)} />
        : label.slice(0, 1).toUpperCase()}
    </span>
  );
}

/* A connection named as its card names it, for lists that pick connections
   rather than manage them. Callers pass the names so a control's own label
   can reuse them. */
export function ConnectionLabel({ connection, title, subtitle }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ConnectionLogo engine={connection.engine || 'unknown'} label={title} custom={connection.custom} logoColor={connection.logo_color} size={18} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-13 font-medium text-ink">{title}</span>
        {subtitle && <span className="truncate text-xs text-ink-3">{subtitle}</span>}
      </span>
    </span>
  );
}

/* The confirm dialog's title and message before a delete. `shared` is the
   caller's own connection that others use: they read it live from its
   creator's vault (cowork-server's LayeredDataVault), so deleting it removes
   it for them too. The operator's share stays listed under its name, and
   cowork-server refuses a new connection under that name until the operator
   stops sharing it. */
export function disconnectPrompt(connection) {
  const { title, subtitle } = connectionIdentity(connection);
  const messageKey = connection.shared === true ? 'connectionCard.disconnectShared' : 'datasource.removeMessage';
  return {
    title: i18n.t('connectionCard.disconnectTitle', { ns: 'library', name: title }),
    // Two accounts of one app share a title, so the message names the account.
    message: isDatasourceRow(connection)
      ? i18n.t('connectionCard.removeDatasource', { ns: 'library', name: subtitle })
      : (
        <>
          {subtitle && <div className="mb-1 font-medium text-ink break-words">{subtitle}</div>}
          {i18n.t(messageKey, { ns: 'library' })}
        </>
      ),
    confirmLabel: i18n.t('connectionCard.disconnect', { ns: 'library' }),
    destructive: true,
  };
}

/* `onShare` puts a Share button on the card (a database connection the caller
   manages, while auth says they may share). */
function useConnectionSlots({
  connection, onDelete, onModify, justConnected = false, orgName = null, onShare,
}) {
  const { t } = useTranslation('library');
  const [busy, setBusy] = useState(false);
  const [confirm, confirmModal] = useConfirm();
  const engine = connection.engine || 'unknown';
  const { title, subtitle } = connectionIdentity(connection);
  const legacy = isLegacyEngine(engine);
  // The activator's own label is all a screen reader hears for the item.
  const describedTitle = connection.custom ? t('connectionCard.customTitle', { title }) : title;
  const repairHint = legacy ? t('connectionCard.repairHint') : '';
  const needsReconnect = connection.status === 'needs_reconnect';
  // The summary API omits status for healthy saved connections. Do not paint
  // an unfamiliar explicit status green as if we had checked it successfully
  // — a blank-but-present status ('') is unfamiliar too, not "no status".
  const connected = connection.status == null || connection.status === 'connected';
  const statusLabel = needsReconnect ? t('connectionCard.reconnectNeeded')
    : connected ? t('connections.connected') : humanLabel(connection.status);
  /* Only an explicit `managed: true` from the server makes the card read-only;
     a connection without the field keeps its Disconnect button. An explicit
     `shared: true` badges it Shared, whether someone else shares it with the
     caller (`managed` too, so read-only) or it's the caller's own that others
     use (keeps Disconnect). Managed is left for a connection the operator
     provides, which no person created. */
  const managed = connection.managed === true;
  const shared = connection.shared === true;
  /* A database connection says who may use it with the access pill while
     sharing is on; the pill then stands in for the Shared or Managed badge. */
  const accessChoice = isDatasourceRow(connection) ? datasourceAudienceChoice(connection) : null;
  const badge = accessChoice ? null : shared ? t('share.shared') : managed ? t('connectionCard.managed') : null;
  // An MCP connection's tool access, or the access the server reports for
  // another sign-in (Slack over REST always reads and writes); a missing MCP
  // mode runs as read. A custom MCP connection runs the tools the user
  // picked, so it has none.
  const hasAccessMode = (connection.method === 'mcp' || Boolean(connection.access_mode)) && !isCustomMcp(engine);
  const accessLabel = hasAccessMode
    ? t(ACCESS_LABEL_KEYS[connection.access_mode] || ACCESS_LABEL_KEYS.read)
    : null;
  const openDetails = typeof onModify === 'function' ? () => onModify(connection) : undefined;

  const handleRemove = async () => {
    if (!(await confirm(disconnectPrompt(connection)))) return;
    setBusy(true);
    try {
      await onDelete?.(connection);
    } finally {
      setBusy(false);
    }
  };

  return {
    leading: <ConnectionLogo engine={engine} label={title} custom={connection.custom} logoColor={connection.logo_color} />,
    title,
    badges: connection.custom || badge || accessLabel || accessChoice ? (
      <>
        {connection.custom && <Badge variant="muted" size="sm">{t('connectionCard.custom')}</Badge>}
        {badge && <Badge variant="muted" size="sm">{badge}</Badge>}
        {accessChoice && (
          <AccessTag
            choice={accessChoice}
            // A recipient sees only the part of the audience that reaches
            // them, so their tag says restricted without naming anyone.
            teamIds={connection.sharedWithYou ? [] : connection.audience.allowedTeamIds}
            userIds={connection.sharedWithYou ? [] : connection.audience.allowedUserIds}
            orgName={orgName}
            kind={SHARED_KIND.DATASOURCE}
            testId="connection-access"
          />
        )}
        {accessLabel && (
          <Badge variant="muted" size="sm">{accessLabel}</Badge>
        )}
      </>
    ) : undefined,
    description: subtitle,
    meta: legacy ? <span className="text-ink-4">{t('connectionCard.legacy')}</span> : undefined,
    // Connected is the normal state, so it shows nothing.
    state: needsReconnect ? { tone: 'warning', label: statusLabel }
      : connected ? undefined : { tone: 'muted', label: statusLabel },
    onActivate: openDetails,
    // The one thing to do now, when there is one, then the rest in the menu.
    // The row itself opens the details.
    actions: (
      <>
        {needsReconnect && openDetails && !managed && (
          <Button variant="subtle" size="sm" onClick={openDetails} disabled={busy}>{t('connectionCard.reconnect')}</Button>
        )}
        {!managed && (
          <OverflowMenu
            size="sm"
            disabled={busy}
            label={t('connectionCard.actionsLabel', { title: describedTitle, subtitle })}
            items={[
              onShare && { id: 'share', icon: Ico.userPlus(14), label: t('datasourceShare.share'), onClick: () => onShare(connection) },
              onShare && { divider: true },
              { id: 'disconnect', icon: Ico.trash(14), label: t('connectionCard.disconnect'), danger: true, onClick: handleRemove },
            ].filter(Boolean)}
          />
        )}
        {confirmModal}
      </>
    ),
    /* The details of a managed connection open read-only, with no Reconnect,
       so its name says View. */
    activateLabel: t('connectionCard.activateLabel', {
      action: managed ? 'view' : needsReconnect ? 'reconnect' : 'manage',
      title: describedTitle,
      subtitle,
      hint: repairHint,
    }),
    busy,
    // Just connected, back from the connect flow (ENG-5106): a brief glow.
    'data-just-connected': justConnected ? '' : undefined,
  };
}

export default function ConnectionCard(props) {
  // Two lines of content: the card fits them rather than the grid's taller default.
  return <ItemCard as="article" className="min-h-0" {...useConnectionSlots(props)} />;
}

export function ConnectionRow(props) {
  return <ListItem as="article" {...useConnectionSlots(props)} />;
}
