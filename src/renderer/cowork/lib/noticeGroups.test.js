import { describe, expect, it } from 'vitest';
import { groupNotices, noticeVariant } from './noticeGroups';

let seq = 0;
const n = (kind, scheduleId, minutesAgo, { outcome, read } = {}) => {
  seq += 1;
  return {
    id: `n${seq}`,
    kind: kind.includes('.') ? kind : `scheduled_run.${kind}`,
    subject: scheduleId,
    target: scheduleId ? { scheduleId, ...(outcome ? { outcome } : {}) } : {},
    createdAt: new Date(Date.UTC(2026, 11, 21, 12) - minutesAgo * 60_000).toISOString(),
    readAt: read ? '2026-12-21T12:00:00Z' : null,
  };
};
const shape = (sections) => sections.map(({ section, groups }) => [
  section, groups.map((g) => `${g.key}x${g.count}${g.recovered ? ' recovered' : ''}`),
]);

describe('noticeVariant', () => {
  it('reads the outcome before the run kind', () => {
    expect(noticeVariant(n('failed', 's', 0, { outcome: 'waiting_for_user' }))).toBe('waiting');
    expect(noticeVariant(n('failed', 's', 0, { outcome: 'task_refused' }))).toBe('refused');
    expect(noticeVariant(n('succeeded', 's', 0, { outcome: 'partial_refusal' }))).toBe('partial');
    expect(noticeVariant(n('stopped', 's', 0))).toBe('stopped');
    expect(noticeVariant(n('something.new', null, 0))).toBe('other');
  });
});

describe('groupNotices', () => {
  it('folds a schedule’s repeats across other notices and keeps the newest', () => {
    const list = [
      n('failed', 'digest', 10),
      n('failed', 'inbox', 20, { outcome: 'waiting_for_user' }),
      n('failed', 'digest', 30, { read: true }),
      n('failed', 'digest', 40),
    ];
    const [needs, problems] = groupNotices(list);
    expect(needs.groups[0].count).toBe(1);
    const digest = problems.groups[0];
    expect(digest).toMatchObject({ key: 'digest:failed', count: 3, unread: 2, recovered: false });
    expect(digest.notice).toBe(list[0]);
    expect(digest.notices).toHaveLength(3);
  });

  it('orders sections and drops empty ones', () => {
    expect(shape(groupNotices([n('succeeded', 'a', 1), n('failed', 'b', 2)]))).toEqual([
      ['problems', ['b:failedx1']],
      ['finished', ['a:succeededx1']],
    ]);
    expect(groupNotices([])).toEqual([]);
    expect(groupNotices(null)).toEqual([]);
  });

  it('marks problems recovered by a newer success, and puts them last', () => {
    const list = [
      n('succeeded', 'digest', 5),
      n('stopped', 'prices', 60),
      ...Array.from({ length: 9 }, (_, i) => n('failed', 'digest', 10 + i * 60)),
    ];
    expect(shape(groupNotices(list))).toEqual([
      ['problems', ['prices:stoppedx1', 'digest:failedx9 recovered']],
      ['finished', ['digest:succeededx1']],
    ]);
  });

  it('keeps a failure newer than the last success live', () => {
    const [problems] = groupNotices([n('failed', 'digest', 1), n('succeeded', 'digest', 5)]);
    expect(problems.groups[0].recovered).toBe(false);
  });

  it('never folds notices without a schedule', () => {
    const [finished] = groupNotices([n('something.new', null, 1), n('something.new', null, 2)]);
    expect(finished.groups.map((g) => g.count)).toEqual([1, 1]);
  });

  it('never folds waiting questions, so each one is answered on its own', () => {
    const list = [
      n('failed', 'inbox', 1, { outcome: 'waiting_for_user' }),
      n('failed', 'inbox', 2, { outcome: 'waiting_for_user' }),
    ];
    const [needs] = groupNotices(list);
    expect(needs.groups.map((g) => [g.notice, g.notices])).toEqual([[list[0], [list[0]]], [list[1], [list[1]]]]);
  });

  it('dims a question a newer success made stale, after the live ones', () => {
    const list = [
      n('succeeded', 'brief', 5),
      n('failed', 'inbox', 10, { outcome: 'waiting_for_user' }),
      n('failed', 'brief', 20, { outcome: 'waiting_for_user' }),
    ];
    expect(shape(groupNotices(list))[0]).toEqual(['needs', [`${list[1].id}x1`, `${list[2].id}x1 recovered`]]);
  });

  it('never marks finished rows recovered', () => {
    const [finished] = groupNotices([n('succeeded', 'a', 1), n('succeeded', 'a', 5)]);
    expect(finished.groups[0].recovered).toBe(false);
  });
});
