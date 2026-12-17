// An account created from a website sign-up keeps what the visitor came for,
// and the token hands it back in any browser. Home opens it like the website
// link would, but only on the person's first visit before their first task,
// once the task list has loaded empty, and records that the account brought it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import HomeView from './HomeView';
import { captureConsoleHandoff, holdAccountEntry, __resetAccountEntriesForTests } from '../lib/consoleHandoff';
import { noteAccountVisit, __resetAccountVisitForTests } from '../lib/accountVisit';
import { __resetDraftsForTests } from '../lib/draftStore';
import { reset as resetOnboarding } from '../components/onboarding/onboardingStore';

const { trackComposerReady, setEntryAttribution } = vi.hoisted(() => ({
  trackComposerReady: vi.fn(),
  setEntryAttribution: vi.fn(),
}));
vi.mock('../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackComposerReady,
  setEntryAttribution,
}));
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), fetchSkills: vi.fn(async () => []) }));

const REMOVE_SLIDES = { name: 'Remove Slides mode' };
const FROM_ACCOUNT = { useCase: 'slides', start: 'make', landing: null, campaign: 'spring', content: null, via: 'account' };

const b64url = (obj) => btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tokenFor = (claims) => `${b64url({ alg: 'none' })}.${b64url({ sub: 'user-new', ...claims })}.sig`;

// web-main's side: the token arrives on the account's first visit here.
const signIn = (entry = 'usecase=slides&start=make&campaign=spring') => {
  const token = tokenFor(entry ? { signup_entry: entry } : {});
  noteAccountVisit(token);
  holdAccountEntry(token);
};

function Home({ showFor, firstRun }) {
  const [prefill, setPrefill] = useState(null);
  return (
    <HomeView
      onSend={vi.fn(async () => true)}
      activeTasks={[]}
      onSelectTask={vi.fn()}
      onClearActive={vi.fn()}
      project={{ name: 'general' }}
      projects={[{ name: 'general' }]}
      models={[]}
      onProjectChange={vi.fn()}
      onModelChange={vi.fn()}
      configReady
      onOpenSettings={vi.fn()}
      serverOnline
      skipIntro
      prefill={prefill}
      onPrefill={(text, select) => setPrefill({ text, bump: Date.now(), select })}
      onPrefillConsumed={() => setPrefill(null)}
      galleryOffered
      onShowUseCase={showFor}
      firstRun={firstRun}
    />
  );
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  __resetDraftsForTests();
  __resetAccountVisitForTests();
  __resetAccountEntriesForTests();
  trackComposerReady.mockClear();
  setEntryAttribution.mockClear();
  resetOnboarding();
});

const settle = () => new Promise((r) => setTimeout(r, 50));

describe('HomeView sign-up entry from the account', () => {
  it('opens the start on a first visit with no tasks, and records that the account brought it', async () => {
    signIn();
    const showFor = vi.fn();
    render(<Home showFor={showFor} firstRun />);

    expect(await screen.findByRole('button', REMOVE_SLIDES)).toBeInTheDocument();
    await waitFor(() => expect(showFor).toHaveBeenCalledWith('slides', { start: 'make' }));
    expect(trackComposerReady).toHaveBeenCalledWith('site', null, false, null, { arrival: FROM_ACCOUNT });
    expect(setEntryAttribution).toHaveBeenCalledWith('site', null, null, FROM_ACCOUNT);
  });

  it('waits for the task list to load empty, even after a failed load', async () => {
    signIn();
    const showFor = vi.fn();
    // Loading, or a failed load: not a first visit yet.
    const { rerender } = render(<Home showFor={showFor} firstRun={false} />);
    await settle();
    expect(showFor).not.toHaveBeenCalled();
    expect(trackComposerReady).not.toHaveBeenCalled();

    rerender(<Home showFor={showFor} firstRun />);
    await waitFor(() => expect(showFor).toHaveBeenCalledWith('slides', { start: 'make' }));
  });

  it('opens plain Home for someone who already has a task', async () => {
    signIn();
    const showFor = vi.fn();
    render(<Home showFor={showFor} firstRun={false} />);
    await settle();
    expect(screen.queryByRole('button', REMOVE_SLIDES)).toBeNull();
    expect(showFor).not.toHaveBeenCalled();
    expect(trackComposerReady).not.toHaveBeenCalled();
  });

  it('opens plain Home for a use case Cowork doesn\'t have, with no error', async () => {
    signIn('usecase=time-travel&start=make');
    const showFor = vi.fn();
    render(<Home showFor={showFor} firstRun />);
    await settle();
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    expect(showFor).not.toHaveBeenCalled();
    expect(trackComposerReady).not.toHaveBeenCalled();
  });

  it('opens the website link as the link when it holds the account\'s own values', async () => {
    window.history.replaceState(null, '', '/?from=site&usecase=slides&start=make&campaign=spring');
    captureConsoleHandoff();
    signIn();
    const showFor = vi.fn();
    render(<Home showFor={showFor} firstRun />);

    await waitFor(() => expect(showFor).toHaveBeenCalledWith('slides', { start: 'make' }));
    expect(showFor).toHaveBeenCalledTimes(1);
    expect(trackComposerReady).toHaveBeenCalledTimes(1);
    expect(trackComposerReady.mock.calls[0][4].arrival.via).toBe('link');
  });

  it('opens the account\'s own start over a website link with another campaign', async () => {
    window.history.replaceState(null, '', '/?from=site&usecase=slides&start=improve&campaign=someone-else');
    captureConsoleHandoff();
    signIn();
    const showFor = vi.fn();
    render(<Home showFor={showFor} firstRun />);

    await waitFor(() => expect(showFor).toHaveBeenCalledWith('slides', { start: 'make' }));
    expect(showFor).toHaveBeenCalledTimes(1);
    expect(trackComposerReady).toHaveBeenCalledTimes(1);
    expect(trackComposerReady.mock.calls[0][4].arrival).toMatchObject({ campaign: 'spring', via: 'account' });
  });

  it('lets a console card win when both are there', async () => {
    window.history.replaceState(null, '', '/?from=console&mode=games&sample=classic-snake-game');
    captureConsoleHandoff();
    signIn();
    const showFor = vi.fn();
    render(<Home showFor={showFor} firstRun />);
    await settle();

    expect(screen.queryByRole('button', REMOVE_SLIDES)).toBeNull();
    expect(showFor).not.toHaveBeenCalledWith('slides', expect.anything());
    expect(trackComposerReady).toHaveBeenCalledTimes(1);
    expect(trackComposerReady.mock.calls[0][0]).toBe('console');
  });
});
