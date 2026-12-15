// ENG-5349: on a new person's first visit, before their first task, New task
// drops the project picker and the Cowork / Compare / Code switch beneath the
// box, so the box is the one thing to look at.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import HomeView from './HomeView';
import { __resetDraftsForTests } from '../lib/draftStore';

vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), fetchSkills: vi.fn(async () => []) }));

const renderHome = (overrides = {}) => render(
  <HomeView
    onSend={vi.fn(async () => true)}
    activeTasks={[]}
    onSelectTask={vi.fn()}
    onClearActive={vi.fn()}
    project={{ name: 'general' }}
    projects={[{ name: 'general' }]}
    models={[{ id: 'kimi', name: 'Kimi' }]}
    onProjectChange={vi.fn()}
    onModelChange={vi.fn()}
    configReady
    serverOnline
    skipIntro
    onPrefill={vi.fn()}
    modeSwitch={<button type="button">Mode switch</button>}
    {...overrides}
  />,
);

beforeEach(() => {
  window.localStorage.clear();
  __resetDraftsForTests();
});

describe('New task on a first visit', () => {
  it('hides the project picker and the mode switch', () => {
    renderHome({ firstRun: true });
    expect(screen.queryByRole('button', { name: 'Mode switch' })).toBeNull();
    expect(document.querySelector('.meta-row')).toBeNull();
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('shows both again past the first visit', () => {
    renderHome();
    expect(screen.getByRole('button', { name: 'Mode switch' })).toBeInTheDocument();
    expect(document.querySelector('.meta-row')).not.toBeNull();
  });
});
