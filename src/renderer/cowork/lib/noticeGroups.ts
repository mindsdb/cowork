// The bell's notices as the panel shows them: sorted into sections, with
// repeats folded into one row.
//
// Sections, in this order, each drawn only when it has a row:
//   needs     a run waiting for the person's answer
//   problems  runs that failed, stopped at a limit, or were declined in whole
//             or in part
//   finished  successful runs, and kinds this client cannot word
//
// Folding: notices of one schedule with the same variant (failed, stopped,
// succeeded, …) become one group, whether or not other notices came between
// them, so a schedule failing nine times is one row saying so. The group takes
// the newest notice's time and opens the newest notice. A notice without a
// schedule is a group of its own, and so is every waiting question: opening a
// row marks all its notices read, and each question needs its own answer.
//
// Recovered: a Needs you or Problems group is `recovered` when the same
// schedule has a success notice newer than the group's newest notice: the
// question went stale or the failures stopped. Those groups stay in their
// section, after the live ones, and are drawn dimmed. Successes only post a
// notice when the person asked for them, so without one a group stays live:
// the rule never hides anything the inbox cannot vouch for.

import { runKind } from './noticeText';

type Notice = {
  id: string;
  kind: string;
  createdAt: string;
  readAt?: string | null;
  target?: { scheduleId?: string; outcome?: string } | null;
};
type Group = { key: string; variant: ReturnType<typeof noticeVariant>; notice: Notice; notices: Notice[] };
type Summary = Group & { count: number; unread: number; recovered: boolean };

export const SECTIONS = ['needs', 'problems', 'finished'];

// 'waiting' | 'failed' | 'stopped' | 'refused' | 'partial' | 'succeeded' | 'other'
export function noticeVariant(notice: Notice) {
  const kind = runKind(notice);
  if (!kind) return 'other';
  const outcome = notice.target?.outcome;
  if (outcome === 'task_refused') return 'refused';
  if (outcome === 'partial_refusal') return 'partial';
  if (kind === 'failed' && outcome === 'waiting_for_user') return 'waiting';
  return kind;
}

const SECTION_OF = {
  waiting: 'needs',
  failed: 'problems',
  stopped: 'problems',
  refused: 'problems',
  partial: 'problems',
  succeeded: 'finished',
  other: 'finished',
};

const time = (notice: Notice) => Date.parse(notice.createdAt) || 0;

// `notices` newest first, as the server sends them. Returns the non-empty
// sections in order: [{ section, groups: [{ key, variant, notice, notices,
// count, unread, recovered }] }].
export function groupNotices(notices: Notice[]) {
  const groups = new Map<string, Group>();
  const lastSuccess = new Map<string | undefined, number>();
  for (const notice of notices || []) {
    if (!notice?.id) continue;
    const variant = noticeVariant(notice);
    const scheduleId = notice.target?.scheduleId;
    if (variant === 'succeeded' && scheduleId) {
      lastSuccess.set(scheduleId, Math.max(lastSuccess.get(scheduleId) || 0, time(notice)));
    }
    const key = scheduleId && variant !== 'waiting' ? `${scheduleId}:${variant}` : notice.id;
    const group = groups.get(key);
    if (group) {
      group.notices.push(notice);
      if (time(notice) > time(group.notice)) group.notice = notice;
    } else {
      groups.set(key, { key, variant, notice, notices: [notice] });
    }
  }

  const bySection = new Map<string, Summary[]>(SECTIONS.map((s) => [s, []]));
  for (const group of groups.values()) {
    const section = SECTION_OF[group.variant];
    const success = lastSuccess.get(group.notice.target?.scheduleId) || 0;
    bySection.get(section)!.push({
      ...group,
      count: group.notices.length,
      unread: group.notices.filter((n) => !n.readAt).length,
      recovered: section !== 'finished' && success > time(group.notice),
    });
  }
  return SECTIONS
    .map((section) => ({
      section,
      groups: bySection.get(section)!.sort((a, b) => (
        Number(a.recovered) - Number(b.recovered) || time(b.notice) - time(a.notice)
      )),
    }))
    .filter((s) => s.groups.length > 0);
}
