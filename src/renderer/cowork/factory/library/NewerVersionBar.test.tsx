import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { changeLocale } from '../../../lib/i18n';
import { NewerVersionBar, type NewerVersionBarProps } from './NewerVersionBar';
import type { PageActor, PageVersion } from './pages';

const BUILD: PageActor = { kind: 'session', id: 'build-12a' };

function version(actor: PageActor, number = 6, actorName?: string, flowAgent?: PageVersion['actor_flow_agent']): PageVersion {
  return {
    page_id: 'pg_1', version: number, sha256: 'sha-' + number, base_version: number - 1, actor, summary: null,
    restored_from: null, created_at: '2026-12-06T12:00:00Z', ...actorName !== undefined && { actor_name: actorName },
    ...flowAgent !== undefined && { actor_flow_agent: flowAgent },
  };
}

/* Draws the bar inside a status region, as the page draws its notices. */
function bar(props: Partial<NewerVersionBarProps> = {}) {
  const onShowDiff = vi.fn();
  const onMerge = vi.fn();
  render(<div role="status"><NewerVersionBar newer={version(BUILD)} agent="Build" writerSessionId={BUILD.id} onShowDiff={onShowDiff} diffShown={false}
    onMerge={onMerge} merging={false} mergeFailed={false} {...props} /></div>);
  return { onShowDiff, onMerge };
}

/* The page's one status region, which holds the bar's line. */
function statusRegion(): HTMLElement {
  return screen.getByRole('status');
}

/* Any live region inside the status region, which would announce the line a
   second time. */
function liveRegionsInside(region: HTMLElement): Element[] {
  return Array.from(region.querySelectorAll('[role="alert"], [role="status"], [role="log"], [aria-live]'));
}

interface WriterCase {
  writer: string;
  newer: PageVersion;
  agent: string | null;
  line: string;
}

const WRITERS: WriterCase[] = [
  { writer: 'the page\'s agent', newer: version(BUILD), agent: 'Build', line: 'Build saved version 6 while you were editing.' },
  {
    writer: 'the session, when the page names no agent', newer: version(BUILD), agent: null,
    line: 'build-12a saved version 6 while you were editing.',
  },
  {
    writer: 'another agent, started to update the page', newer: version({ kind: 'session', id: 'update-31' }, 6, 'start-14'),
    agent: 'Build', line: 'start-14 saved version 6 while you were editing.',
  },
  {
    writer: 'another agent by its label, such as Start work on a work item\'s description',
    newer: version({ kind: 'session', id: 'start-12' }, 6, 'start-12', 'start_work'),
    agent: null, line: 'Start work saved version 6 while you were editing.',
  },
  {
    writer: 'an edit outside Cowork', newer: version({ kind: 'external', id: null }, 7), agent: 'Build',
    line: 'An edit outside Cowork saved version 7 while you were editing.',
  },
  {
    writer: 'an edit outside Cowork with the session the sidecar suspects of it, by its name',
    newer: version({ kind: 'external', id: 'start-12', name: 'Start work' }, 7), agent: 'Build',
    line: 'An edit outside Cowork, possibly by Start work, saved version 7 while you were editing.',
  },
  {
    writer: 'an edit outside Cowork with the session the sidecar suspects of it, by its id when it has no name',
    newer: version({ kind: 'external', id: 'start-12', name: null }, 7), agent: 'Build',
    line: 'An edit outside Cowork, possibly by start-12, saved version 7 while you were editing.',
  },
  {
    writer: 'the user elsewhere', newer: version({ kind: 'user', id: 'owner' }), agent: 'Build',
    line: 'You saved version 6 while you were editing.',
  },
  {
    writer: 'Auto, which writes the Auto decision log', newer: version({ kind: 'auto', id: null }, 3), agent: null,
    line: 'Auto saved version 3 while you were editing.',
  },
];

it.each(WRITERS)('names $writer as the writer of the newer version', ({ newer, agent, line }) => {
  bar({ newer, agent });
  expect(statusRegion()).toHaveTextContent(line);
  expect(statusRegion()).not.toHaveTextContent('Couldn\'t load');
});

it('takes no live role inside the page\'s status region, and draws no icon', () => {
  bar({ mergeFailed: true });
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(liveRegionsInside(statusRegion())).toEqual([]);
  expect(statusRegion().querySelector('svg')).toBeNull();
});

it('calls back on Show diff and on Merge', () => {
  const { onShowDiff, onMerge } = bar();
  fireEvent.click(screen.getByRole('button', { name: 'Show diff' }));
  expect(onShowDiff).toHaveBeenCalledTimes(1);
  expect(onMerge).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
  expect(onMerge).toHaveBeenCalledTimes(1);
  expect(onShowDiff).toHaveBeenCalledTimes(1);
});

it('marks Show diff pressed while its diff shows', () => {
  bar({ diffShown: true });
  expect(screen.getByRole('button', { name: 'Show diff' })).toHaveAttribute('aria-pressed', 'true');
});

it('holds Merge back while a merge is on its way, keeps it focusable, and keeps Show diff', () => {
  const { onMerge } = bar({ merging: true });
  const merge = screen.getByRole('button', { name: 'Merge' });
  expect(merge).toHaveAttribute('aria-disabled', 'true');
  expect(merge).not.toHaveAttribute('disabled');
  merge.focus();
  expect(merge).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Show diff' })).toBeEnabled();
  fireEvent.click(merge);
  expect(onMerge).not.toHaveBeenCalled();
});

it('adds the failure to the line when Merge couldn\'t load the versions, after a space as English writes it', () => {
  bar({ mergeFailed: true });
  const line = screen.getByText(
    'Build saved version 6 while you were editing. Couldn\'t load the versions to merge. Try again.');
  expect(line).toBeVisible();
  expect(line.textContent)
    .toBe('Build saved version 6 while you were editing. Couldn\'t load the versions to merge. Try again.');
  expect(screen.getByRole('button', { name: 'Merge' })).toBeEnabled();
});

/* ja and zh-CN write one sentence after another with no space, so a space
   between the saved line and the failure would read as a typo there. */
it('adds the failure to the line with no space in Japanese', async () => {
  await changeLocale('ja');
  try {
    bar({ mergeFailed: true });
    expect(screen.getByText(/マージするバージョンを読み込めませんでした/).textContent)
      .toBe('編集中にBuildがバージョン6を保存しました。マージするバージョンを読み込めませんでした。もう一度お試しください。');
  } finally {
    await changeLocale('en');
  }
});
