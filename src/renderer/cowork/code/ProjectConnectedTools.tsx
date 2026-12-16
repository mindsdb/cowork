import type { ConnectorConnection } from '../api';
import Ico from '../components/Icons';
import Button from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { FieldSet } from '../components/ui/Field';
import { useTranslation } from '../../lib/i18n';
import { connectionUnavailable } from './developerTools';

function accountLabel(connection: ConnectorConnection): string {
  return connection.display_name || connection.user_label || connection.label || connection.name;
}

export function ProjectConnectedTools({
  connections,
  selected,
  onChange,
  onOpenConnectors,
  required = [],
  leavingDisabled = false,
}: {
  connections: ConnectorConnection[];
  selected: string[];
  onChange: (keys: string[]) => void;
  onOpenConnectors: () => void;
  required?: string[];
  /** Holds the buttons that leave for Connectors, as while a clone runs. */
  leavingDisabled?: boolean;
}) {
  const { t } = useTranslation('code');
  const developerAccounts = connections.filter((connection) => connection.engine === 'github' || connection.engine === 'linear');
  const toggle = (key: string) => onChange(
    selected.includes(key) ? selected.filter((item) => item !== key) : [...selected, key],
  );

  return (
    <FieldSet legend={t('projectConnectedTools.title')}>
      {developerAccounts.length ? (
        <div className="code-project-list">
          {developerAccounts.map((connection) => {
            const key = `${connection.engine}:${connection.name}`;
            const unavailable = connectionUnavailable(connection);
            const label = accountLabel(connection);
            return (
              <div key={key} className={`code-project-connection${unavailable ? ' is-unavailable' : ''}`}>
                <label>
                  <Checkbox size="sm" checked={selected.includes(key)} disabled={unavailable || (required.includes(key) && selected.includes(key))} onCheckedChange={() => toggle(key)} aria-label={label} />
                  <span className="code-project-connection__text"><strong>{label}</strong><small>{connection.engine === 'github' ? 'GitHub' : 'Linear'}{required.includes(key) ? t('projectConnectedTools.usedByRepository') : ''}</small></span>
                </label>
                {unavailable && <Button size="sm" variant="subtle" disabled={leavingDisabled} onClick={onOpenConnectors}>{t('projectConnectedTools.reconnect')}</Button>}
              </div>
            );
          })}
          <div className="code-project-list__actions">
            <Button size="sm" variant="subtle" disabled={leavingDisabled} onClick={onOpenConnectors}>{Ico.link(14)} {t('projectConnectedTools.manage')}</Button>
          </div>
        </div>
      ) : (
        <div className="code-project-list code-project-connected-empty">
          <span>{t('projectConnectedTools.empty')}</span>
          <Button size="sm" variant="subtle" disabled={leavingDisabled} onClick={onOpenConnectors}>{t('projectConnectedTools.open')}</Button>
        </div>
      )}
    </FieldSet>
  );
}
