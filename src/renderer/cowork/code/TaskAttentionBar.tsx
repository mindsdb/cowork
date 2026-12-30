import { useEffect, useRef, useState, useInsertionEffect } from 'react';
import { useTranslation } from '../../lib/i18n';
import Button from '../components/ui/Button';
import Menu from '../components/ui/Menu';
import Ico from '../components/Icons';
import { AppAttention } from '../components/appHeader';
import { codingApi, type CodingSession } from './api';
import { newAttention, taskAttention } from './taskAttention';
import { isAppVisible } from './useAppVisible';
import './task-control.css';

export function TaskAttentionBar({ sessions, selectedId, active, scopeKey, onSelect }: {
  sessions: CodingSession[];
  selectedId: string | null;
  active: boolean;
  scopeKey: string;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation('code');
  const [notifications, setNotifications] = useState(false);
  const [permissionError, setPermissionError] = useState('');
  const previous = useRef(new Map<string, CodingSession>());
  const notices = useRef(new Map<string, Notification>());
  const generation = useRef(0);
  const selectRef = useRef(onSelect);
  useInsertionEffect(() => {
    selectRef.current = onSelect;
  });
  const attention = sessions.filter(session => session.id !== selectedId && taskAttention(session));

  const [shownScopeKey, setShownScopeKey] = useState(scopeKey);
  if (shownScopeKey !== scopeKey) {
    setShownScopeKey(scopeKey);
    setNotifications(false);
    setPermissionError('');
  }
  useEffect(() => {
    // The map itself is never replaced, so cleanup closes the notices raised since.
    const raised = notices.current;
    generation.current += 1;
    previous.current.clear();
    return () => { generation.current += 1; raised.forEach(notice => notice.close()); raised.clear(); };
  }, [scopeKey]);

  useEffect(() => {
    if (!notifications) return;
    let alive = true;
    let checking = false;
    const raised = notices.current;
    const check = async () => {
      // Visible tasks already have inline decisions and an attention list.
      if (checking || (active && isAppVisible())) return;
      checking = true;
      try {
        const page = await codingApi.sessions();
        if (!alive) return;
        for (const session of page.items) {
          const message = newAttention(previous.current.get(session.id), session);
          if (!message) continue;
          raised.get(session.id)?.close();
          const notice = new Notification('MindsHub Code', { body: message, tag: `code-task-${session.id}` });
          raised.set(session.id, notice);
          notice.onclick = () => { if (alive) { window.focus(); selectRef.current(session.id); } notice.close(); };
        }
        previous.current = new Map(page.items.map(session => [session.id, session]));
      } catch { /* Transient polling failures must not become alert storms. */ }
      finally { checking = false; }
    };
    const timer = window.setInterval(() => void check(), 5000);
    return () => { alive = false; window.clearInterval(timer); raised.forEach(notice => notice.close()); raised.clear(); };
  }, [active, notifications, scopeKey]);

  useEffect(() => {
    if (active && isAppVisible()) previous.current = new Map(sessions.map(session => [session.id, session]));
  }, [sessions, active]);

  const toggle = async () => {
    const requestedGeneration = generation.current;
    setPermissionError('');
    if (notifications) { setNotifications(false); return; }
    if (typeof Notification === 'undefined') { setPermissionError(t('taskAttention.bar.unavailable')); return; }
    try {
      const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (requestedGeneration !== generation.current) return;
      if (permission !== 'granted') { setPermissionError(t('taskAttention.bar.denied')); return; }
      previous.current = new Map(sessions.map(session => [session.id, session]));
      setNotifications(true);
    } catch { if (requestedGeneration === generation.current) setPermissionError(t('taskAttention.bar.failed')); }
  };
  const needsLabel = t('taskAttention.bell.needsYou', { count: attention.length });
  // Without a titlebar (MobileShell, isolated tests) the controls keep their
  // inline bar under the task header.
  const bar = <div className="code-attention-bar" aria-label={t('taskAttention.bar.ariaLabel')}>
    <div>{attention.length > 0 && <Button size="sm" variant="subtle" onClick={() => onSelect(attention[0].id)}>{t('taskAttention.bar.needsYou', { count: attention.length })}</Button>}</div>
    <Button size="sm" variant="subtle" aria-pressed={notifications} onClick={() => void toggle()}>{notifications ? t('taskAttention.bar.on') : t('taskAttention.bar.off')}</Button>
    {permissionError && <p role="status">{permissionError}</p>}
  </div>;
  // In the titlebar's app zone: a bell, badged while a task needs you. Its menu
  // lists those tasks and holds the away toggle. Code only: the task list
  // stops refreshing while Cowork is in front, so a count there would be
  // stale. Away alerts keep running either way.
  const bell = <Menu
    ariaLabel={t('taskAttention.bell.menuLabel')}
    side="bottom"
    align="end"
    width={260}
    trigger={<Button variant="subtle" size="sm" icon className="app-attention-bell" aria-label={attention.length ? t('taskAttention.bell.triggerNeedsYou', { count: attention.length }) : t('taskAttention.bell.trigger')}>
      {Ico.bell(16)}
      {attention.length > 0 && <span className="app-attention-bell__badge" aria-hidden="true">{attention.length}</span>}
    </Button>}
    items={[
      attention.length
        ? { heading: <span className="app-attention-bell__heading">{needsLabel}</span> }
        : { heading: <span className="app-attention-bell__heading">{t('taskAttention.bell.none')}</span> },
      ...attention.map(session => ({ id: session.id, icon: Ico.code(14), label: session.title || t('taskAttention.bell.untitled'), onClick: () => onSelect(session.id) })),
      { divider: true },
      { id: 'away', icon: Ico.bell(14), label: notifications ? t('taskAttention.bar.on') : t('taskAttention.bar.off'), hint: notifications ? t('taskAttention.bell.onHint') : undefined, keepOpen: true, onClick: () => void toggle() },
      ...(permissionError ? [{ heading: <span className="app-attention-bell__error" role="status">{permissionError}</span> }] : []),
    ]}
  />;
  return <AppAttention fallback={bar}>{active ? bell : null}</AppAttention>;
}
