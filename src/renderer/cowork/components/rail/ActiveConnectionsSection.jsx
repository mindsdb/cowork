// The chat's connections in the side panel, each with a switch that turns it
// off for this chat only. It edits the same per-chat mute list as the
// composer's switches, so both always show the same state. An MCP connection
// also shows how many tools it sends with each message, about how many tokens
// their definitions take, and opens a popup with the tools themselves.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../ui';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { useTranslation } from '../../../lib/i18n';
import { fetchConnectionToolContext } from '../../api';
import { connectionMuteKey, matchesConnectionEntry, normalizeComposerDisabledConnections } from '../../lib/connectionMutes';
import { isCustomMcp } from '../../lib/customMcp';

/**
 * The name a person knows a connection by: a custom MCP server's label rather
 * than its generated id, and the connection's own name otherwise.
 *
 * @param {{ engine: string, name: string, user_label?: string | null }} connection
 * @returns {string}
 */
function connectionName(connection) {
  if (isCustomMcp(connection.engine)) return connection.user_label || connection.name;
  return connection.name;
}

/**
 * The line under a connection's name: "MCP server" for a custom MCP server,
 * whose engine id means nothing to a reader, the app's name otherwise.
 */
function connectionKind(connection, t) {
  if (isCustomMcp(connection.engine)) return t('messages.connectionIdentity.mcpServer', { ns: 'projects' });
  return connection.display_name || connection.engine;
}

/** Whether a connection's sign-in was revoked, so a chat cannot use it until it is reconnected. */
function needsReconnect(connection) {
  return connection.status === 'needs_reconnect';
}

/** Whether a connection sends MCP tools with each message. */
function isMcpConnection(connection) {
  return connection.method === 'mcp' || isCustomMcp(connection.engine);
}

/**
 * The chat's MCP tool context, fetched when the section mounts (the chat opens),
 * when the turned-off list changes and when connections change elsewhere. One
 * request runs at a time; a change while it runs asks again when it ends, and
 * only the newest answer is shown. A refusal, an older server or org mode
 * leaves `rows` null, so the panel shows no size and no error.
 *
 * @returns {{ loading: boolean, rows: object[] | null }}
 */
function useToolContext(disabledConnections, enabled) {
  const [state, setState] = useState({ loading: enabled, rows: null });
  const latest = useRef(disabledConnections);
  const run = useRef({ busy: false, again: false, live: true });

  // Before the effect that asks, so a request always sends the newest list.
  useEffect(() => {
    latest.current = disabledConnections;
  });

  const refresh = useCallback(() => {
    const r = run.current;
    if (r.busy) {
      r.again = true;
      return;
    }
    /** Sends one request, and another when the list changed while it ran. */
    function ask() {
      r.busy = true;
      r.again = false;
      setState((prev) => ({ ...prev, loading: true }));
      fetchConnectionToolContext(latest.current)
        .then((rows) => rows, () => null)
        .then((rows) => {
          r.busy = false;
          if (!r.live) return;
          if (r.again) {
            ask();
            return;
          }
          setState({ loading: false, rows });
        });
    }
    ask();
  }, []);

  const key = (disabledConnections || []).map((d) => connectionMuteKey(d.engine, d.name)).sort().join('\n');
  useEffect(() => {
    if (enabled) refresh();
  }, [enabled, key, refresh]);

  useEffect(() => {
    if (!enabled) return undefined;
    window.addEventListener('anton:connections-changed', refresh);
    return () => window.removeEventListener('anton:connections-changed', refresh);
  }, [enabled, refresh]);

  useEffect(() => {
    const r = run.current;
    r.live = true;
    return () => { r.live = false; };
  }, []);

  return state;
}

/**
 * One MCP connection's tool count and size. Clicking it opens a popup with
 * each tool as sent (name and description) and, with `onManageTools`, a
 * Manage tools button that closes the popup and opens the connection's settings.
 */
function ToolContextLine({ connection, name, row, loading, onManageTools }) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const titleId = useId();
  if (!row) {
    return loading ? <span className="text-xs text-ink-4">{t('rail.context.toolsLoading')}</span> : null;
  }
  if (row.error) return <span className="text-xs text-ink-4">{t('rail.context.toolsUnavailable')}</span>;
  const summary = t('rail.context.toolsSummary', { count: row.tools.length, tokens: row.est_tokens });
  const close = () => setOpen(false);
  const manage = () => {
    setOpen(false);
    onManageTools(connection);
  };
  return (
    <>
      <button
        type="button"
        className="self-start m-0 p-0 border-0 bg-transparent text-left text-xs text-ink-3 [font-family:inherit] cursor-pointer underline-offset-2 hover:underline"
        aria-haspopup="dialog"
        aria-label={t('rail.context.showTools', { name })}
        onClick={() => setOpen(true)}
      >
        {summary}
      </button>
      <Modal open={open} onClose={close} size="md" labelledBy={titleId}>
        <ModalHeader id={titleId} title={name} subtitle={summary} onClose={close} />
        <ModalBody>
          <ul className="m-0 p-0 list-none flex flex-col gap-3">
            {row.tools.map((tool) => (
              <li key={tool.name} className="flex flex-col gap-0.5">
                <span className="text-sm font-mono text-ink break-all">{tool.name}</span>
                <span className="text-sm text-ink-3 whitespace-pre-wrap break-words">{tool.description}</span>
              </li>
            ))}
          </ul>
        </ModalBody>
        {typeof onManageTools === 'function' && (
          <ModalFooter>
            <Button variant="subtle" onClick={manage}>{t('rail.context.manageTools')}</Button>
          </ModalFooter>
        )}
      </Modal>
    </>
  );
}

/**
 * Lists `connections` with a switch each, or a reconnect notice in place of the
 * switch for one whose sign-in was revoked; renders nothing when there are none.
 *
 * @param {object} props
 * @param {object[]} props.connections The composer's connection list for this chat.
 * @param {{ engine: string, name: string, datasource_id?: number, shared?: boolean }[]} [props.disabledConnections] The chat's turned-off connections.
 * @param {(connection: object, useInChat: boolean) => void} [props.onToggleConnection]
 *   Turns a connection on (`true`) or off (`false`) for this chat.
 * @param {(connection: object) => void} [props.onManageTools] Opens a connection's settings, where its tools are switched.
 */
export function ActiveConnectionsSection({ connections, disabledConnections = [], onToggleConnection, onManageTools }) {
  const { t } = useTranslation('shell');
  const hasMcp = Array.isArray(connections) && connections.some((c) => isMcpConnection(c) && !needsReconnect(c));
  const context = useToolContext(disabledConnections, hasMcp);
  if (!Array.isArray(connections) || connections.length === 0) return null;
  const off = normalizeComposerDisabledConnections(disabledConnections);
  const sharedLabel = t('composer.menu.sharedWithYou', { ns: 'chat' });
  const rows = new Map((context.rows || []).map((row) => [connectionMuteKey(row.engine, row.name), row]));
  return (
    <section className="flex flex-col gap-0.5" aria-label={t('rail.context.activeConnections')}>
      <div className="flex items-center justify-between px-1 mb-1">
        <span className="section-label">
          {t('rail.context.activeConnections')}{` · ${connections.length}`}
        </span>
      </div>
      <div className="px-1 pb-1 text-[11px] text-ink-4 leading-[1.5]">{t('rail.context.connectionsHint')}</div>
      {connections.map((connection) => {
        const muted = off.some((entry) => matchesConnectionEntry(entry, connection));
        const name = connectionName(connection);
        const kind = connectionKind(connection, t);
        const switchName = connection.sharedWithYou ? `${name} · ${sharedLabel}` : name;
        const revoked = needsReconnect(connection);
        return (
          <div key={connection.datasourceId != null ? `datasource:${connection.datasourceId}` : `${connection.engine}:${connection.name}`} className="flex items-start gap-2 px-1 py-1">
            <span className="flex-1 min-w-0 flex flex-col">
              <span className={`text-sm font-medium truncate${muted ? ' text-ink-3' : ''}`}>{name}</span>
              <span className="text-xs text-ink-3 truncate">{connection.sharedWithYou ? `${kind} · ${sharedLabel}` : kind}</span>
              {!muted && !revoked && isMcpConnection(connection) && (
                <ToolContextLine connection={connection} name={name} row={rows.get(connectionMuteKey(connection.engine, connection.name))} loading={context.loading} onManageTools={onManageTools} />
              )}
            </span>
            {revoked ? (
              <span className="shrink-0 text-xs text-ink-3">{t('rail.context.reconnectNeeded')}</span>
            ) : (
              <button
                type="button"
                role="switch"
                aria-checked={!muted}
                aria-label={muted
                  ? t('rail.context.enableConnection', { name: switchName })
                  : t('rail.context.disableConnection', { name: switchName })}
                className={`toggle shrink-0${muted ? '' : ' on'}`}
                disabled={typeof onToggleConnection !== 'function'}
                onClick={() => onToggleConnection(connection, muted)}
              >
                <span className="toggle-thumb" />
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
