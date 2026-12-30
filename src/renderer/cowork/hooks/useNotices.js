import { useCallback, useEffect, useInsertionEffect, useRef, useState } from 'react';
import {
  fetchNotices, markAllNoticesRead, markNoticeRead,
} from '../api';
import { msg, noticeText, runKind } from '../lib/noticeText';

// How often the newest notices are read. Window focus and navigation read
// them too, so an idle app still hears within a minute.
export const NOTICE_POLL_MS = 60_000;
// A notice older than this is backlog: it shows in the bell, but no system
// notification or toast is raised for it.
export const NOTICE_FRESH_MS = 5 * 60_000;
// Slack for a client clock a little ahead of the server's.
const CLOCK_SLACK_MS = 60_000;
const LIST_LIMIT = 50;
// The newest notices each poll reads to find new ones.
const POLL_LIMIT = 20;

// The notices to announce now: unread, of a kind this client can word, created
// since this client started listening and within the last few minutes, and not
// announced already. Everything else waits in the bell.
export function noticesToAnnounce(notices, { announced, since, now }) {
  return (notices || []).filter((notice) => {
    if (!notice?.id || notice.readAt || announced.has(notice.id) || !runKind(notice)) return false;
    const created = Date.parse(notice.createdAt);
    if (!Number.isFinite(created)) return false;
    return created >= since && created >= now - NOTICE_FRESH_MS;
  });
}

function autoPausedSchedule(schedules, scheduleId) {
  if (!scheduleId) return false;
  const schedule = (schedules || []).find((s) => s.id === scheduleId);
  return schedule?.state === 'auto_paused';
}

const DEFAULT_API = { fetchNotices, markNoticeRead, markAllNoticesRead };

// The account's notices, for the sidebar bell, and the system notification or
// toast for a notice that has just arrived.
//
// - Reads the newest notices and the unread count every minute, on window
//   focus, and whenever `routeKey` changes. New notices are found by id.
// - `available` is false until the server answers, and stays false on a
//   server without notices (404), which hides the bell. Such a server is
//   still asked on each poll, quietly, so the bell appears after it updates.
// - A fresh notice raises a desktop or browser notification where the user
//   allows one, and a toast otherwise; each opens its target on click and
//   marks the notice read, as picking it in the bell does.
//   Which run endings post a notice is the account's choice, applied by the
//   server.
// - A task the server auto-paused gets its own notification
//   (useAutoPauseNotifications), so the failure that paused it raises none.
//   `resolveSchedules()` returns the current schedules for that check; the
//   server records the pause before it posts the notice.
//
// `onOpen(notice, options)` opens a notice's target. `toast(notice)` and
// `closeToast(id)` show and remove an in-app toast.
export function useNotices({
  routeKey, onOpen, toast, closeToast, resolveSchedules, api = DEFAULT_API,
} = {}) {
  const [available, setAvailable] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notices, setNotices] = useState([]);
  // 'idle' | 'loading' | 'ready' | 'failed', for the list.
  const [listStatus, setListStatus] = useState('idle');

  const refs = useRef({});
  const announcedRef = useRef(new Set());
  const [since] = useState(() => Date.now() - CLOCK_SLACK_MS);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const open = useCallback((notice, options) => {
    refs.current.onOpen?.(notice, options);
  }, []);

  const announce = useCallback(async (list) => {
    const fresh = noticesToAnnounce(list, {
      announced: announcedRef.current, since, now: Date.now(),
    });
    if (fresh.length === 0) return;
    for (const notice of fresh) announcedRef.current.add(notice.id);
    const allowed = typeof Notification !== 'undefined' && Notification.permission === 'granted';
    let schedules = null;
    if (allowed && fresh.some((n) => ['failed', 'stopped'].includes(runKind(n)))) {
      try { schedules = await refs.current.resolveSchedules?.(); } catch { /* announce anyway */ }
    }
    if (!mountedRef.current) return;
    for (const notice of fresh) {
      const text = noticeText(notice);
      if (!allowed) {
        const id = `notice-${notice.id}`;
        refs.current.toast?.({
          id,
          type: text.kind === 'succeeded' ? 'success' : 'danger',
          title: text.line,
          actionProps: {
            children: msg('openAction'),
            onClick: () => {
              refs.current.openNotice(notice);
              refs.current.closeToast?.(id);
            },
          },
        });
        continue;
      }
      if (['failed', 'stopped'].includes(text.kind) && autoPausedSchedule(schedules, notice.target?.scheduleId)) continue;
      const shown = new Notification(text.title, { body: text.body, tag: `notice-${notice.id}` });
      shown.onclick = () => {
        window.focus();
        refs.current.openNotice(notice);
        shown.close();
      };
    }
  }, [since]);

  const loadList = useCallback(async () => {
    setListStatus((s) => (s === 'ready' ? s : 'loading'));
    let data;
    try {
      data = await refs.current.api.fetchNotices({ limit: LIST_LIMIT });
    } catch {
      if (mountedRef.current) setListStatus((s) => (s === 'ready' ? s : 'failed'));
      return null;
    }
    if (!mountedRef.current) return null;
    if (!data) {
      setAvailable(false);
      setListStatus('idle');
      return null;
    }
    setAvailable(true);
    setNotices(data.notices);
    setUnreadCount(data.unreadCount);
    setListStatus('ready');
    return data.notices;
  }, []);

  // The list for the open bell. What the user sees there needs no
  // notification afterwards.
  const showList = useCallback(async () => {
    const list = await loadList();
    for (const notice of list || []) announcedRef.current.add(notice.id);
  }, [loadList]);

  // Each poll reads the newest notices, not just the count: a count can stay
  // the same while one notice is read elsewhere and another arrives, and the
  // new one must still be announced. The open list is left alone; it is read
  // again when the bell opens.
  const pollingRef = useRef(false);
  const poll = useCallback(async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    try {
      let data;
      // A failed read keeps what was last known; the next poll tries again.
      try { data = await refs.current.api.fetchNotices({ limit: POLL_LIMIT }); } catch { return; }
      if (!mountedRef.current) return;
      if (!data) {
        setAvailable(false);
        return;
      }
      setAvailable(true);
      setUnreadCount(data.unreadCount);
      await announce(data.notices);
    } finally {
      pollingRef.current = false;
    }
  }, [announce]);

  // On mount, and on every navigation.
  useEffect(() => { poll(); }, [routeKey, poll]);

  useEffect(() => {
    const timer = setInterval(poll, NOTICE_POLL_MS);
    const onFocus = () => { poll(); };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [poll]);

  // Opens a notice, from the list or from its notification or toast, and
  // marks it read, with `related`: the repeats folded into its row. The list
  // and count change at once; a failed write is corrected by the next read.
  // `options` passes through to onOpen (`{ view: 'schedule' }` asks for the
  // schedule's page rather than the run).
  const openNotice = useCallback((notice, related = [], options) => {
    if (!notice) return;
    const unread = [notice, ...related].filter((n, i, all) => (
      !n.readAt && all.findIndex((m) => m.id === n.id) === i
    ));
    if (unread.length > 0) {
      const readAt = new Date().toISOString();
      const ids = new Set(unread.map((n) => n.id));
      setNotices((list) => list.map((n) => (ids.has(n.id) ? { ...n, readAt } : n)));
      setUnreadCount((c) => Math.max(0, c - unread.length));
      for (const n of unread) Promise.resolve(refs.current.api.markNoticeRead(n.id)).catch(() => {});
    }
    open(notice, options);
  }, [open]);
  useInsertionEffect(() => {
    Object.assign(refs.current, { onOpen, toast, closeToast, resolveSchedules, api, openNotice });
  });

  const markAllRead = useCallback(() => {
    const readAt = new Date().toISOString();
    setNotices((list) => list.map((n) => (n.readAt ? n : { ...n, readAt })));
    setUnreadCount(0);
    Promise.resolve(refs.current.api.markAllNoticesRead()).catch(() => {});
  }, []);

  return {
    available, unreadCount, notices, listStatus, showList, openNotice, markAllRead,
  };
}

export default useNotices;
