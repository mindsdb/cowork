// The chat's connections in the side panel, each with a switch that turns it
// off for this chat only. It edits the same per-chat mute list as the
// composer's switches, so both always show the same state.

import { useTranslation } from '../../../lib/i18n';
import { connectionMuteKey } from '../../lib/connectionMutes';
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
 * Lists `connections` with a switch each; renders nothing when there are none.
 *
 * @param {object} props
 * @param {object[]} props.connections The composer's connection list for this chat.
 * @param {{ engine: string, name: string }[]} [props.disabledConnections] The chat's turned-off connections.
 * @param {(connection: object, useInChat: boolean) => void} [props.onToggleConnection]
 *   Turns a connection on (`true`) or off (`false`) for this chat.
 */
export function ActiveConnectionsSection({ connections, disabledConnections = [], onToggleConnection }) {
  const { t } = useTranslation('shell');
  if (!Array.isArray(connections) || connections.length === 0) return null;
  const off = new Set((disabledConnections || []).map((d) => connectionMuteKey(d.engine, d.name)));
  return (
    <section className="flex flex-col gap-0.5" aria-label={t('rail.context.activeConnections')}>
      <div className="flex items-center justify-between px-1 mb-1">
        <span className="section-label">
          {t('rail.context.activeConnections')}{` · ${connections.length}`}
        </span>
      </div>
      <div className="px-1 pb-1 text-[11px] text-ink-4 leading-[1.5]">{t('rail.context.connectionsHint')}</div>
      {connections.map((connection) => {
        const muted = off.has(connectionMuteKey(connection.engine, connection.name));
        const name = connectionName(connection);
        return (
          <div key={`${connection.engine}:${connection.name}`} className="flex items-center gap-2 px-1 py-1">
            <span className="flex-1 min-w-0 flex flex-col">
              <span className={`text-sm font-medium truncate${muted ? ' text-ink-3' : ''}`}>{name}</span>
              <span className="text-xs text-ink-3 truncate">{connection.display_name || connection.engine}</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={!muted}
              aria-label={muted
                ? t('rail.context.enableConnection', { name })
                : t('rail.context.disableConnection', { name })}
              className={`toggle shrink-0${muted ? '' : ' on'}`}
              disabled={typeof onToggleConnection !== 'function'}
              onClick={() => onToggleConnection(connection, muted)}
            >
              <span className="toggle-thumb" />
            </button>
          </div>
        );
      })}
    </section>
  );
}
