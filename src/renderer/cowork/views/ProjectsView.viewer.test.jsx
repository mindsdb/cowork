import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

// A viewer of a project shared with them reads it and starts no task in it
// (ENG-5283): its payload says `capabilities.canRun: false`, and the server
// refuses the start too. The detail's composer says so instead of sending.

vi.mock('../api', () => ({
  createProject: vi.fn(), renameProject: vi.fn(), revealProjectInFinder: vi.fn(),
  fetchArtifacts: vi.fn(async () => []), countNonEmptyMemory: vi.fn(() => 0),
  fetchMemory: vi.fn(async () => ({ sections: [] })),
}));
vi.mock('../components/rail', () => ({
  WorkingFolderBox: () => null, ContextBox: () => null, ScheduledBox: () => null,
  RailPanel: ({ children }) => children, RailToggle: () => null,
}));
vi.mock('../components/Composer', () => ({
  default: ({ disabled, placeholder }) => (
    <textarea aria-label="Agent composer" disabled={disabled} placeholder={placeholder} />
  ),
}));
vi.mock('../components/task', () => ({ TaskList: () => null }));
vi.mock('../components/project/NewProjectModal', () => ({ default: () => null }));
vi.mock('../../platform/host', () => ({ host: { isWeb: true, isMobileShell: false }, getAccessToken: async () => null }));

import ProjectsView from './ProjectsView';

const project = (capabilities) => ({
  id: 'p-1', name: 'planning', display_name: 'Planning', path: '/projects/planning', capabilities,
});

it("disables the composer of a project the caller can't run tasks in", () => {
  const viewing = project({ canRun: false, canWriteFiles: false, canEditInstructions: false });
  render(<ProjectsView projects={[viewing]} selectedProject={viewing} />);
  const composer = screen.getByRole('textbox', { name: 'Agent composer' });
  expect(composer).toBeDisabled();
  expect(composer.getAttribute('placeholder')).not.toMatch(/Planning/);
});

it.each([
  ['an editor', { canRun: true, canWriteFiles: true, canEditInstructions: true }],
  ['an older server that sends no canRun', { canEditInstructions: true }],
])('keeps the composer for %s', (_name, capabilities) => {
  const editing = project(capabilities);
  render(<ProjectsView projects={[editing]} selectedProject={editing} />);
  expect(screen.getByRole('textbox', { name: 'Agent composer' })).toBeEnabled();
});
