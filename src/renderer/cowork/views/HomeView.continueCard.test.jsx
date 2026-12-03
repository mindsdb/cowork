// The Continue card shows on Home only while Home is in view. Home stays
// mounted behind the Code workspace, and a card mounted there would count as
// shown to someone who never saw it.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import HomeView from './HomeView';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchSkills: vi.fn(async () => []) };
});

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
    continueCard={<div data-testid="continue-card-slot" />}
    {...props}
  />,
);

describe('HomeView Continue card slot', () => {
  it('shows the card on a plain Home in view', () => {
    renderHome();
    expect(screen.getByTestId('continue-card-slot')).toBeInTheDocument();
  });

  it('leaves it out while Home sits behind another workspace', () => {
    renderHome({ active: false });
    expect(screen.queryByTestId('continue-card-slot')).toBeNull();
  });
});
