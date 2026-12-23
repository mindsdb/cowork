import { describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { fetchArtifacts } from '../../api';
import { ProjectCard, ProjectRow, visibleStats } from './ProjectCard.jsx';

vi.mock('../../api', () => ({
  fetchMemory: () => Promise.resolve({}),
  fetchArtifacts: vi.fn(async () => []),
  countNonEmptyMemory: () => 0,
}));

describe('visibleStats', () => {
  it('pluralizes each stat, using the singular form for exactly 1', () => {
    const stats = { tasks: 1, memories: 3, schedules: 2, artifacts: 1 };
    expect(visibleStats(stats)).toEqual([
      { key: 'tasks', label: '1 task' },
      { key: 'memories', label: '3 memories' },
      { key: 'schedules', label: '2 schedules' },
      { key: 'artifacts', label: '1 artifact' },
    ]);
  });

  it('omits zero and undefined values', () => {
    const stats = { tasks: 0, memories: undefined, schedules: 2, artifacts: 0 };
    expect(visibleStats(stats)).toEqual([
      { key: 'schedules', label: '2 schedules' },
    ]);
  });

  it('returns an empty array when every stat is zero or undefined', () => {
    expect(visibleStats({ tasks: 0, memories: 0, schedules: 0, artifacts: 0 })).toEqual([]);
    expect(visibleStats({})).toEqual([]);
    expect(visibleStats(undefined)).toEqual([]);
  });
});

// Pin + menu always show, in flow, so they never cover the name field, the
// title, or a row's meta. Pinned by class: happy-dom computes no Tailwind.
describe.each([
  ['ProjectCard', ProjectCard],
  ['ProjectRow', ProjectRow],
])('%s actions', (_name, Item) => {
  const project = { id: 'p1', name: 'alpha', path: '/p/alpha' };
  const cluster = () => screen.getByRole('button', { name: 'Project menu' }).closest('[data-item-actions]');

  it('sit in flow and stay visible at rest', () => {
    render(<Item project={project} />);
    expect(cluster()).not.toHaveClass('absolute');
    expect(cluster()).not.toHaveClass('opacity-0');
  });

  it('sit in flow and stay visible on a pinned project', () => {
    render(<Item project={project} pinned />);
    expect(cluster()).not.toHaveClass('absolute');
    expect(cluster()).not.toHaveClass('opacity-0');
  });

  it('sit in flow beside the rename field instead of over it', () => {
    render(<Item project={project} editing />);
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    expect(cluster()).not.toHaveClass('absolute');
  });
});

/* ENG-5106: who made a project, and when; the viewer's own reads "Created
   by you". */
describe('ProjectCard attribution', () => {
  const project = (createdBy) => ({
    name: 'roadmap', path: '/p/roadmap',
    attribution: { createdBy: { email: createdBy }, lastModifiedAt: '2026-12-04T10:30:56Z' },
  });

  // Your own project needs no byline, and no card carries a date.
  it('says nothing for the viewer\'s own project, and shows no date', () => {
    render(<ProjectCard project={project('me@acme.com')} tasks={[]} viewerEmail="me@acme.com" />);
    expect(screen.queryByText(/Created by/)).toBeNull();
    expect(screen.queryByText(/2026/)).toBeNull();
  });

  it("names someone else's email", () => {
    render(<ProjectCard project={project('ana@acme.com')} tasks={[]} viewerEmail="me@acme.com" />);
    expect(screen.getByText('Created by ana@acme.com')).toBeInTheDocument();
  });

  // A row is one line: who made it stays on the card.
  it('leaves it off the one-line row', () => {
    render(<ProjectRow project={project('ana@acme.com')} tasks={[]} viewerEmail="me@acme.com" />);
    expect(screen.queryByText(/Created by/)).toBeNull();
  });
});

// The name gets the card's top line; who can see it leads the footer. A row
// has room for it beside the name.
describe('ProjectCard sharing tag', () => {
  const tag = <span data-testid="tag">Only you</span>;
  it('sits in the card footer, not beside the name', () => {
    render(<ProjectCard project={{ name: 'roadmap', path: '/p/roadmap' }} tasks={[]} sharingTag={tag} />);
    expect(screen.getByTestId('tag').closest('.mt-auto')).not.toBeNull();
  });
  it('sits beside the name on a row', () => {
    render(<ProjectRow project={{ name: 'roadmap', path: '/p/roadmap' }} tasks={[]} sharingTag={tag} />);
    expect(screen.getByTestId('tag').closest('.mt-auto')).toBeNull();
    expect(screen.getByTestId('tag')).toBeInTheDocument();
  });
});

// Schedules name their project only by id; the server sends no project name.
describe.each([
  ['ProjectCard', ProjectCard],
  ['ProjectRow', ProjectRow],
])('%s schedule count', (_name, Component) => {
  const project = { id: 'p1', name: 'alpha', path: '/p/alpha' };
  const scheduled = [
    { id: 's1', title: 'Daily digest', projectId: 'p1' },
    { id: 's2', title: 'Weekly report', projectId: 'p2' },
  ];

  it('counts the schedules whose projectId is the project', () => {
    render(<Component project={project} tasks={[]} scheduled={scheduled} />);
    expect(screen.getByText('1 schedule')).toBeInTheDocument();
  });
});

it('refreshes the artifact count for a new project ID at the same path', async () => {
  const project = { id: 'p1', name: 'alpha', path: '/p/alpha' };
  const artifacts = [{ projectId: 'p1' }, { projectId: 'p2' }, { projectId: 'p2' }];
  fetchArtifacts.mockClear().mockResolvedValueOnce(artifacts).mockResolvedValueOnce(artifacts);
  const { rerender } = render(<ProjectCard project={project} />);
  expect(await screen.findByText('1 artifact')).toBeInTheDocument();
  rerender(<ProjectCard project={{ ...project }} />);
  expect(fetchArtifacts).toHaveBeenCalledTimes(1);
  rerender(<ProjectCard project={{ ...project, id: 'p2' }} />);
  expect(await screen.findByText('2 artifacts')).toBeInTheDocument();
});

it('ignores a late artifact failure from the previous project', async () => {
  let rejectPrevious;
  const previous = new Promise((_, reject) => { rejectPrevious = reject; });
  fetchArtifacts.mockReturnValueOnce(previous).mockResolvedValueOnce([{ projectId: 'p2' }]);
  const project = { id: 'p1', name: 'alpha', path: '/p/alpha' };
  const { rerender } = render(<ProjectCard project={project} />);
  rerender(<ProjectCard project={{ ...project, id: 'p2' }} />);
  expect(await screen.findByText('1 artifact')).toBeInTheDocument();
  await act(async () => { rejectPrevious(new Error('late failure')); });
  expect(screen.getByText('1 artifact')).toBeInTheDocument();
});
