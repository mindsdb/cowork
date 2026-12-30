// `<NoticeBell>` — the sidebar header's bell: the unread count, and a panel of
// the account's notices in sections (Needs you, Problems, Finished), with a
// schedule's repeats folded into one row (lib/noticeGroups). Each row's one
// action opens what it is about (a problem row: its schedule's run history)
// and marks the row's notices read. State and
// polling live in useNotices; this only draws them.
//
// The bell shows whenever the server offers notices, even with none yet, so
// the history is one click away; the badge shows only while something is unread. Arrow keys
// move between the panel's buttons.
//
// `useNoticeMenuItems` gives the same groups as plain menu rows, for the
// collapsed rail's bell and its More menu fly-out.

import { useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import {
  Bell, BellOff, CircleAlert, CircleCheck, MessageCircleQuestion,
} from 'lucide-react';
import { Button, EmptyState, Spinner, Tooltip } from './ui';
import { Icon } from './ui/Icon';
import { useCloseOnFrameFocus } from './ui/useCloseOnFrameFocus';
import { groupNotices } from '../lib/noticeGroups';
import { msg, noticeText } from '../lib/noticeText';
import { relativeAge } from '../lib/formatTime';
import { useTranslation } from '../../lib/i18n';
import { badgeText } from '../lib/badgeText';
import { popupPadding } from './ui/popupPadding';

const UNREAD_DOT = <span className="inline-block w-[6px] h-[6px] rounded-full bg-accent" aria-hidden="true" />;
// Read rows keep the dot's width so the lines stay aligned.
const NO_DOT = <span className="inline-block w-[6px]" aria-hidden="true" />;

const SECTION_LOOK = {
  needs: { icon: MessageCircleQuestion, tile: 'bg-warning-bg text-warning' },
  problems: { icon: CircleAlert, tile: 'bg-danger-bg text-danger' },
  finished: { icon: CircleCheck, tile: 'bg-success-bg text-success' },
};

export { badgeText };

// A group's words: the task name, and what happened to it. A kind this client
// cannot word reads as the server's own summary, with no phrase.
function groupWords(group, t) {
  if (group.variant === 'other') return { name: noticeText(group.notice).line, phrase: '' };
  return {
    name: group.notice.subject || msg('untitled'),
    phrase: t(`notices.phrase.${group.variant}`, { count: group.count }),
  };
}

function Status({ listStatus, t }) {
  if (listStatus === 'failed') {
    return <p className="m-0 px-4 py-5 text-sm text-ink-3">{t('notices.loadFailed')}</p>;
  }
  if (listStatus === 'ready') {
    return (
      <EmptyState
        size="sm"
        icon={<Icon of={BellOff} size={20} />}
        title={t('notices.emptyTitle')}
        description={t('notices.emptyDescription')}
        style={{ padding: '24px 16px' }}
      />
    );
  }
  return <span className="flex justify-center py-5"><Spinner /></span>;
}

function NoticeRow({ group, section, onOpen, t }) {
  const look = SECTION_LOOK[section];
  const { name, phrase } = groupWords(group, t);
  const age = relativeAge(group.notice.createdAt);
  const textId = `notice-row-${group.key}`;
  return (
    <li className={`flex items-start gap-2.5 px-4 py-2.5 ${group.recovered ? 'opacity-60' : ''}`}>
      <span className="shrink-0 flex mt-[11px]">{group.unread > 0 ? UNREAD_DOT : NO_DOT}</span>
      <span className={`shrink-0 inline-flex items-center justify-center w-[28px] h-[28px] rounded-lg ${look.tile}`} aria-hidden="true">
        <Icon of={look.icon} size={16} />
      </span>
      <span id={textId} className="flex-1 min-w-0 flex flex-col gap-0.5">
        <span className={`text-13 leading-snug [overflow-wrap:anywhere] ${group.unread > 0 ? 'text-ink' : 'text-ink-2'}`}>
          {group.unread > 0 && <span className="sr-only">{t('notices.unread')} </span>}
          <span className="font-semibold">{name}</span>
          {phrase && ` ${phrase}`}
        </span>
        <span className="text-sm text-ink-4">
          {group.recovered ? `${t('notices.recovered')} · ${age}` : age}
        </span>
      </span>
      <Button
        size="xs"
        variant={section === 'needs' && !group.recovered ? 'primary' : 'default'}
        className="shrink-0 self-center"
        data-notice-action=""
        aria-describedby={textId}
        onClick={() => onOpen(group)}
      >
        {t(`notices.action.${openFor(section, group).action}`)}
      </Button>
    </li>
  );
}

// What a row's action opens, and the label saying so. A problem row opens its
// schedule's run history; anything else, or a problem without a schedule,
// opens what the notice points at, so it must not promise runs.
function openFor(section, group) {
  if (section === 'needs') return { action: 'answer' };
  if (section === 'problems' && group.notice.target?.scheduleId) {
    return { action: 'viewRuns', view: { view: 'schedule' } };
  }
  return { action: 'open' };
}

// Up and Down step through the panel's buttons, wrapping at the ends.
function moveFocus(event) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const buttons = [...event.currentTarget.querySelectorAll('button:not([disabled])')];
  if (buttons.length === 0) return;
  event.preventDefault();
  const at = buttons.indexOf(document.activeElement);
  const step = event.key === 'ArrowDown' ? 1 : -1;
  const next = at === -1 ? (step === 1 ? 0 : buttons.length - 1) : (at + step + buttons.length) % buttons.length;
  buttons[next].focus();
}

// The groups as menu rows, under section headings: the collapsed rail's bell
// and its More menu's Notifications fly-out.
export function useNoticeMenuItems({
  unreadCount = 0, notices = [], listStatus = 'idle', openNotice, markAllRead,
}) {
  const { t } = useTranslation('shell');
  const label = t('notices.ariaLabel', { count: unreadCount });
  const sections = groupNotices(notices);

  const body = sections.flatMap(({ section, groups }) => [
    { heading: <span className="section-label">{t(`notices.sections.${section}`)}</span> },
    ...groups.map((group) => {
      const { name, phrase } = groupWords(group, t);
      return {
        id: group.key,
        icon: group.unread > 0 ? UNREAD_DOT : NO_DOT,
        label: (
          <span className={`flex flex-col min-w-0 max-w-[250px] gap-0.5 ${group.recovered ? 'opacity-60' : ''}`}>
            <span className={`whitespace-normal leading-snug ${group.unread > 0 ? 'text-ink' : 'text-ink-3'}`}>
              {group.unread > 0 && <span className="sr-only">{t('notices.unread')} </span>}
              <span className="font-semibold">{name}</span>
              {phrase && ` ${phrase}`}
            </span>
            <span className="text-sm text-ink-4">{relativeAge(group.notice.createdAt)}</span>
          </span>
        ),
        onClick: () => openNotice?.(group.notice, group.notices, openFor(section, group).view),
      };
    }),
  ]);

  const items = [
    { heading: <span className="text-sm font-semibold text-ink-3">{t('notices.title')}</span> },
    ...(body.length > 0 ? body : [{ heading: <Status listStatus={listStatus} t={t} /> }]),
  ];
  if (body.length > 0) {
    items.push({ divider: true }, {
      id: 'mark-all-read',
      label: t('notices.markAllRead'),
      disabled: unreadCount === 0,
      keepOpen: true,
      onClick: () => markAllRead?.(),
    });
  }
  return { label, items };
}

export default function NoticeBell({
  available, unreadCount = 0, notices = [], listStatus = 'idle', showList, openNotice, markAllRead,
}) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation('shell');
  useCloseOnFrameFocus(open, () => setOpen(false));
  if (!available) return null;
  const sections = groupNotices(notices);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) showList?.();
      }}
    >
      <Tooltip content={t('notices.title')}>
        <Popover.Trigger
          render={(
            <Button
              variant="subtle"
              icon
              size="sm"
              aria-label={t('notices.ariaLabel', { count: unreadCount })}
              className="relative [-webkit-app-region:no-drag]"
            >
              <Icon of={Bell} size={16} />
              {unreadCount > 0 && (
                <span
                  aria-hidden="true"
                  data-testid="notice-badge"
                  className="absolute top-[1px] right-[1px] min-w-[14px] h-[14px] px-[3px] rounded-full bg-accent text-[var(--accent-solid-ink)] text-[9.5px] font-semibold leading-[14px] text-center pointer-events-none"
                >
                  {badgeText(unreadCount)}
                </span>
              )}
            </Button>
          )}
        />
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={8} collisionPadding={popupPadding()} style={{ zIndex: 90 }}>
          <Popover.Popup
            className="flex flex-col bg-surface rounded-[14px] shadow-sh-popup overflow-hidden outline-none font-body [-webkit-app-region:no-drag]"
            style={{ width: 'min(400px, 92vw)', maxHeight: 'min(560px, var(--available-height, 560px))' }}
            onKeyDown={moveFocus}
          >
            <div className="flex items-center justify-between gap-2 py-2.5 px-4 border-b border-t-0 border-x-0 border-solid border-line">
              <Popover.Title className="m-0 text-base font-semibold text-ink">{t('notices.title')}</Popover.Title>
              <Button size="xs" variant="subtle" disabled={unreadCount === 0} onClick={() => markAllRead?.()}>
                {t('notices.markAllRead')}
              </Button>
            </div>
            <div className="overflow-y-auto overscroll-contain pb-1">
              {sections.length === 0 && <Status listStatus={listStatus} t={t} />}
              {sections.map(({ section, groups }) => (
                <section key={section} aria-labelledby={`notice-section-${section}`}>
                  <h3 id={`notice-section-${section}`} className="section-label m-0 px-4 pt-3 pb-1">
                    {t(`notices.sections.${section}`)}
                  </h3>
                  <ul className="list-none m-0 p-0">
                    {groups.map((group) => (
                      <NoticeRow
                        key={group.key}
                        group={group}
                        section={section}
                        t={t}
                        onOpen={(g) => {
                          setOpen(false);
                          openNotice?.(g.notice, g.notices, openFor(section, g).view);
                        }}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
