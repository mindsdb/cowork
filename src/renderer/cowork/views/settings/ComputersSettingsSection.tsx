import { useCallback, useEffect, useState, type KeyboardEvent } from 'react';
import { Cloud, Monitor, Pencil, Plus } from 'lucide-react';
import { Icon } from '../../components/ui/Icon';

import type { CodeComputer } from '../../code/api';
import { codingApi } from '../../code/api';
import { isAppVisible, subscribeAppVisibility } from '../../code/useAppVisible';
import { ConfirmModal } from '../../components/ConfirmModal';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { codeControlPlaneReachable } from '../../code/controlPlane';
import { ConnectComputerModal } from './ConnectComputerModal';
import { SettingsGroup, SettingsSectionPanel } from './settingsLayout';
import i18n, { useTranslation } from '../../../lib/i18n';

const POLL_INTERVAL_MS = 5_000;
const MAX_POLL_INTERVAL_MS = 60_000;


function platformLabel(platform: CodeComputer['capabilities']['platform']): string {
  if (platform === 'darwin') return 'macOS';
  if (platform === 'windows') return 'Windows';
  return 'Linux';
}


function seenLabel(value: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 20) return i18n.t('settingsTools:computers.seenJustNow');
  if (seconds < 60) return i18n.t('settingsTools:computers.seenSecondsAgo', { count: seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return i18n.t('settingsTools:computers.seenMinutesAgo', { count: minutes });
  return i18n.t('settingsTools:computers.seenHoursAgo', { count: Math.floor(minutes / 60) });
}


function computerDetail(computer: CodeComputer): string {
  const platform = platformLabel(computer.capabilities.platform);
  const architecture = computer.capabilities.architecture === 'arm64'
    ? 'Apple silicon'
    : computer.capabilities.architecture;
  const runtime = computer.capabilities.runtime_version
    .replace(/^cowork-code-runtime-?/, 'Runtime ')
    .replace(/^cowork-desktop-?/, 'Desktop ');
  return [platform, architecture, runtime].filter(Boolean).join(' · ');
}


export default function ComputersSettingsSection() {
  const { t } = useTranslation('settingsTools');
  const [computers, setComputers] = useState<CodeComputer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [connectOpen, setConnectOpen] = useState(false);
  // A plain desktop's Code service is private to this machine, so no other
  // computer can connect to it: the connect flow only shows where it can work.
  const canConnectComputers = codeControlPlaneReachable();
  const [editingId, setEditingId] = useState('');
  const [editingName, setEditingName] = useState('');
  const [revoking, setRevoking] = useState<CodeComputer | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState('');

  const refresh = useCallback(async (quiet = false): Promise<boolean> => {
    if (!quiet) setLoading(true);
    try {
      const page = await codingApi.computers();
      setComputers(page.items);
      setError('');
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : i18n.t('settingsTools:computers.loadFailed'));
      return false;
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let timer = 0;
    let delay = POLL_INTERVAL_MS;
    let inFlight = false;
    let disposed = false;
    const poll = async (quiet: boolean) => {
      if (inFlight) return;
      inFlight = true;
      window.clearTimeout(timer);
      const ok = await refresh(quiet);
      inFlight = false;
      if (disposed) return;
      delay = ok ? POLL_INTERVAL_MS : Math.min(delay * 2, MAX_POLL_INTERVAL_MS);
      timer = window.setTimeout(() => { if (isAppVisible()) void poll(true); }, delay);
    };
    const onVisibilityChange = () => { if (isAppVisible()) void poll(true); };
    void poll(false);
    const unsubscribeVisibility = subscribeAppVisibility(onVisibilityChange);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unsubscribeVisibility();
    };
  }, [refresh]);

  const saveName = async (computer: CodeComputer) => {
    const next = editingName.trim();
    if (!next || next === computer.name) {
      setEditingId('');
      return;
    }
    try {
      const updated = await codingApi.renameComputer(computer.id, next);
      setComputers((items) => items.map((item) => item.id === updated.id ? updated : item));
      setEditingId('');
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('computers.renameFailed'));
    }
  };

  const revoke = async (computer: CodeComputer) => {
    setRevokeBusy(true);
    setRevokeError('');
    try {
      await codingApi.revokeComputer(computer.id);
      setComputers((items) => items.filter((item) => item.id !== computer.id));
      setRevoking(null);
    } catch (reason) {
      setRevokeError(reason instanceof Error ? reason.message : t('computers.revokeFailed'));
    } finally {
      setRevokeBusy(false);
    }
  };

  return (
    <SettingsSectionPanel>
      <SettingsGroup title={t('computers.title')}>
        {canConnectComputers && (
          <div className="flex items-start justify-between gap-6 border-b border-x-0 border-t-0 border-solid border-line py-4">
            <div>
              <h3 className="m-0 text-base font-semibold text-ink">{t('computers.connectTitle')}</h3>
              <p className="m-0 mt-1 max-w-[540px] text-sm leading-5 text-ink-3">{t('computers.connectSubtitle')}</p>
            </div>
            <Button size="sm" variant="tinted" onClick={() => setConnectOpen(true)}>
              <Icon of={Plus} size={14} /> {t('computers.connectButton')}
            </Button>
          </div>
        )}

        <div className="divide-y divide-line">
          {loading && !computers.length && <div className="py-5 text-sm text-ink-3">{t('computers.finding')}</div>}
          {!loading && !computers.length && <div className="py-5 text-sm text-ink-3">{t('computers.empty')}</div>}
          {computers.map((computer) => {
            const isLocal = Boolean(computer.is_local || computer.id === 'local');
            const editing = editingId === computer.id;
            return (
              <div key={computer.id} className="flex items-center gap-3 py-3.5">
                <span className="relative grid h-9 w-9 shrink-0 place-items-center rounded-[9px] border border-solid border-line bg-surface-2 text-ink-3">
                  <Icon of={Monitor} size={16} />
                  <i className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-solid border-[var(--surface)] ${computer.status === 'online' ? 'bg-[var(--ok)]' : 'bg-ink-4'}`} />
                </span>
                <div className="min-w-0 flex-1">
                  {editing ? (
                    <div className="flex max-w-[360px] items-center gap-2">
                      <Input
                        size="sm"
                        value={editingName}
                        onChange={setEditingName}
                        aria-label={t('computers.nameAriaLabel', { name: computer.name })}
                        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                          if (event.key === 'Enter') void saveName(computer);
                          if (event.key === 'Escape') setEditingId('');
                        }}
                        autoFocus
                      />
                      <Button size="xs" variant="primary" onClick={() => void saveName(computer)}>{t('computers.save')}</Button>
                      <Button size="xs" variant="subtle" onClick={() => setEditingId('')}>{t('computers.cancel')}</Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <strong className="truncate text-sm font-semibold text-ink">{computer.name}</strong>
                      {isLocal && <Badge size="xs" variant="muted">{t('computers.thisComputer')}</Badge>}
                    </div>
                  )}
                  <div className="mt-0.5 truncate text-xs text-ink-4">
                    {computerDetail(computer)} · {computer.status === 'online' ? t('computers.online') : t('computers.offline')} · {t('computers.lastSeen', { when: seenLabel(computer.last_seen_at) })}
                    {computer.active_run_count ? ` · ${t('computers.activeTasks', { count: computer.active_run_count })}` : ''}
                  </div>
                </div>
                {!editing && (
                  <Button
                    icon
                    size="sm"
                    variant="subtle"
                    aria-label={t('computers.renameAriaLabel', { name: computer.name })}
                    onClick={() => { setEditingId(computer.id); setEditingName(computer.name); }}
                  >
                    <Icon of={Pencil} size={14} />
                  </Button>
                )}
                {!isLocal && (
                  <Button size="xs" variant="danger" onClick={() => setRevoking(computer)}>{t('computers.revoke')}</Button>
                )}
              </div>
            );
          })}
        </div>
        {error && <div role="alert" className="py-3 text-sm text-[var(--danger)]">{error}</div>}
      </SettingsGroup>

      <SettingsGroup title={t('computers.cloudTitle')}>
        <div className="flex items-center gap-3 py-4">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] border border-solid border-line bg-surface-2 text-ink-4">
            <Icon of={Cloud} size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <strong className="text-sm font-semibold text-ink">{t('computers.managedCompute')}</strong>
              <Badge size="xs" variant="muted">{t('computers.comingSoon')}</Badge>
            </div>
            <div className="mt-0.5 text-xs text-ink-4">{t('computers.managedComputeSubtitle')}</div>
          </div>
        </div>
      </SettingsGroup>

      <ConfirmModal
        open={!!revoking}
        title={revoking ? t('computers.revokeTitle', { name: revoking.name }) : ''}
        message={t('computers.revokeMessage')}
        confirmLabel={t('computers.revoke')}
        destructive
        busy={revokeBusy}
        busyLabel={t('computers.revoking')}
        error={revokeError}
        onClose={() => { setRevoking(null); setRevokeError(''); }}
        onConfirm={() => { if (revoking) void revoke(revoking); }}
      />

      {canConnectComputers && <ConnectComputerModal open={connectOpen} onClose={() => setConnectOpen(false)} />}
    </SettingsSectionPanel>
  );
}
