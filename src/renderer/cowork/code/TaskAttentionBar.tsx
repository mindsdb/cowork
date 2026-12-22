import { useEffect, useRef, useState, useInsertionEffect } from 'react';
import { useTranslation } from '../../lib/i18n';
import Button from '../components/ui/Button';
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
  return <div className="code-attention-bar" aria-label={t('taskAttention.bar.ariaLabel')}>
    <div>{attention.length > 0 && <Button size="sm" variant="subtle" onClick={() => onSelect(attention[0].id)}>{t('taskAttention.bar.needsYou', { count: attention.length })}</Button>}</div>
    <Button size="sm" variant="subtle" aria-pressed={notifications} onClick={() => void toggle()}>{notifications ? t('taskAttention.bar.on') : t('taskAttention.bar.off')}</Button>
    {permissionError && <p role="status">{permissionError}</p>}
  </div>;
}
