import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoworkSkill, SkillCatalogueStatus } from '../../lib/skillsStore';

const skill = (label: string, declarative: string): CoworkSkill => ({
  label,
  description: `${label} description`,
  declarative,
  enabled: true,
  isBuiltin: false,
  projects: [],
  capabilities: { canEdit: true, canDelete: true, canDisable: true },
});

const store = vi.hoisted(() => ({
  skills: [] as CoworkSkill[],
  catalogueStatus: 'loaded' as SkillCatalogueStatus,
}));

vi.mock('../../api', () => ({
  fetchProjects: vi.fn(async () => []),
  uploadSkillFile: vi.fn(),
  fetchSkillSharingCapabilities: vi.fn(async () => ({ enabled: false })),
  fetchMindsHubTeams: vi.fn(async () => ({ reachable: true, teams: [] })),
}));
vi.mock('../../lib/skillsStore', () => ({
  useSkills: () => ({ skills: store.skills, catalogueStatus: store.catalogueStatus, reload: vi.fn() }),
  useSkillNames: () => new Set(store.skills.map((entry) => entry.label)),
  saveSkillAndSync: vi.fn(),
  deleteSkillAndSync: vi.fn(),
  setSkillEnabledForMeAndSync: vi.fn(),
}));
vi.mock('../../components/ui/Toast', () => ({ useToastManager: () => ({ add: vi.fn() }) }));
vi.mock('../../../platform/host', () => ({ host: { isMac: () => false, isWeb: true } }));

// @ts-expect-error SkillsView.jsx ships no declaration file.
import SkillsView from '../../views/SkillsView';
import { requestSkillsLibrarySkill } from './skillsLibraryRequest';

const kickoff = skill('kickoff-ticket', 'Run the kickoff steps.');
const review = skill('review-own-pr', 'Review your own pull request.');
/* The desktop's unedited seeded copy, as cowork-server lists it: a built-in
   under its bare name, changed only through Adapt, and marked adaptable. */
const seededKickoff: CoworkSkill = {
  ...kickoff, isBuiltin: true, canEdit: false, capabilities: { canEdit: false, canDelete: true, canDisable: false }, canAdapt: true,
};

beforeEach(() => {
  store.skills = [kickoff, review];
  store.catalogueStatus = 'loaded';
  requestSkillsLibrarySkill(null);
  localStorage.removeItem('anton:skills-view');
});

describe("Opening a skill in Cowork's Skills library from Factory", () => {
  it('opens the requested skill when the Skills page mounts', () => {
    requestSkillsLibrarySkill('review-own-pr');
    render(<SkillsView />);

    expect(screen.getByText('Review your own pull request.')).toBeInTheDocument();
    expect(screen.queryByText('Run the kickoff steps.')).toBeNull();
  });

  it('opens it on a Skills page already on screen, once the list has loaded', () => {
    store.skills = [];
    store.catalogueStatus = 'loading';
    const { rerender } = render(<SkillsView />);

    act(() => requestSkillsLibrarySkill('kickoff-ticket'));
    expect(screen.queryByText('Run the kickoff steps.')).toBeNull();

    store.skills = [kickoff, review];
    store.catalogueStatus = 'loaded';
    rerender(<SkillsView />);
    expect(screen.getByText('Run the kickoff steps.')).toBeInTheDocument();
  });

  it('drops a request for a skill the list no longer holds, and it never opens later', () => {
    requestSkillsLibrarySkill('deleted-skill');
    const { rerender } = render(<SkillsView />);
    expect(screen.getByText('kickoff-ticket')).toBeInTheDocument();
    expect(screen.queryByText('Run the kickoff steps.')).toBeNull();

    store.skills = [kickoff, review, skill('deleted-skill', 'Came back.')];
    rerender(<SkillsView />);
    expect(screen.queryByText('Came back.')).toBeNull();
  });

  it("opens the skill with its Adapt dialog when Factory's Adapt asked", async () => {
    store.skills = [seededKickoff, review];
    requestSkillsLibrarySkill('kickoff-ticket', { adapt: true });
    render(<SkillsView />);

    expect(await screen.findByRole('dialog', { name: 'Adapt kickoff-ticket' })).toBeInTheDocument();
    expect(screen.getByText('Run the kickoff steps.')).toBeInTheDocument();
  });

  it('opens the skill alone when it was not asked to adapt, or cannot be adapted', async () => {
    store.skills = [seededKickoff, review];
    requestSkillsLibrarySkill('kickoff-ticket');
    const { unmount } = render(<SkillsView />);
    expect(screen.getByText('Run the kickoff steps.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    unmount();

    requestSkillsLibrarySkill('review-own-pr', { adapt: true });
    render(<SkillsView />);
    expect(screen.getByText('Review your own pull request.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
