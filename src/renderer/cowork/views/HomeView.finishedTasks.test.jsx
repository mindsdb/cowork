// Finished tasks on Home (ENG-5106): listed with the running ones, in the same
// rows, saying how each ended, and only while Home is in view. Home stays
// mounted behind the Code workspace, and a row mounted there would count as
// shown to someone who never saw it.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import HomeView from './HomeView';
import { FINISHED_STATE } from '../lib/finishedTasks';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => []) };
});
const analytics = vi.hoisted(() => ({ shown: vi.fn(), clicked: vi.fn() }));
vi.mock('../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackContinueShown: analytics.shown,
  trackContinueClicked: analytics.clicked,
}));

const RUNNING = { id: 'r1', title: 'Market scan', subtitle: 'Working…' };
const MADE = {
  task: { id: 'f1', title: 'CRM comparison', subtitle: '2h ago', updatedAt: '2026-12-01T10:00:00Z' },
  summary: { state: FINISHED_STATE.ARTIFACT, artifactTitle: 'CRM matrix', excerpt: '' },
};
const LOADING = {
  task: { id: 'f2', title: 'Trip plan', subtitle: 'Yesterday', updatedAt: '2026-12-01T09:00:00Z' },
  summary: null,
};

const renderHome = (props = {}) => render(
  <HomeView
    onSend={vi.fn()}
    activeTasks={[]}
    onSelectTask={vi.fn()}
    onClearActive={vi.fn()}
    project={{ name: 'general' }}
    projects={[{ name: 'general' }]}
    models={[]}
    onProjectChange={vi.fn()}
    onModelChange={vi.fn()}
    configReady
    serverOnline
    skipIntro
    onPrefill={vi.fn()}
    {...props}
  />,
);

describe('HomeView finished tasks', () => {
  it('lists finished tasks after the running ones, in the same list', () => {
    renderHome({ activeTasks: [RUNNING], finishedTasks: [MADE, LOADING] });
    const rows = screen.getAllByRole('button', { name: /Market scan|CRM comparison|Trip plan/ });
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(['Market scan', 'CRM comparison', 'Trip plan']);
    const [made, loading] = screen.getAllByTestId('home-finished-task');
    expect(within(made).getByText('Done · made CRM matrix')).toBeInTheDocument();
    // Until its transcript loads, a row says what the task list says.
    expect(within(loading).getByText('Yesterday')).toBeInTheDocument();
    expect(analytics.shown).toHaveBeenCalledWith('f1', expect.objectContaining({ state: 'artifact' }));
  });

  it('shows the list for finished tasks alone, and opens a task from its row', () => {
    const onSelectTask = vi.fn();
    renderHome({ finishedTasks: [MADE], onSelectTask });
    fireEvent.click(screen.getByRole('button', { name: 'CRM comparison' }));
    expect(onSelectTask).toHaveBeenCalledWith('f1');
    expect(analytics.clicked).toHaveBeenCalledWith('f1', { action: 'open', state: 'artifact' });
  });

  it('says how a task ended when it made nothing to show', () => {
    renderHome({
      finishedTasks: [
        { task: { id: 'q', title: 'Q' }, summary: { state: FINISHED_STATE.QUESTION, artifactTitle: '', excerpt: '' } },
        { task: { id: 's', title: 'S' }, summary: { state: FINISHED_STATE.STOPPED, artifactTitle: '', excerpt: '' } },
        { task: { id: 'x', title: 'X' }, summary: { state: FINISHED_STATE.FAILED, artifactTitle: '', excerpt: '' } },
        { task: { id: 'a', title: 'A' }, summary: { state: FINISHED_STATE.ANSWER, artifactTitle: '', excerpt: 'Five spaces fit.' } },
      ],
    });
    const lines = screen.getAllByTestId('home-finished-task').map((row) => row.textContent);
    expect(lines[0]).toContain('Waiting for your answer');
    expect(lines[1]).toContain('You stopped this task before it finished.');
    expect(lines[2]).toContain('This task didn’t finish.');
    expect(lines[3]).toContain('Five spaces fit.');
  });

  it('leaves finished tasks out while Home sits behind another workspace', () => {
    analytics.shown.mockClear();
    renderHome({ active: false, finishedTasks: [MADE] });
    expect(screen.queryByTestId('home-finished-task')).toBeNull();
    expect(analytics.shown).not.toHaveBeenCalled();
  });

  it('Clear empties the list', () => {
    const onClearActive = vi.fn();
    renderHome({ finishedTasks: [MADE], onClearActive });
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onClearActive).toHaveBeenCalled();
  });
});
