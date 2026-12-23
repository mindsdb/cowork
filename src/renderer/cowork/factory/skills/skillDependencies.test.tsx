import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import type { LaunchCheck, LaunchCheckContext } from '../../../../shared/factory-launch-checks';
import type { FactorySkillPreview } from '../../../../shared/factory-contract';
import { DEFAULT_START_PICK } from '../start/StartPicks';
import { HostedStartComposer } from '../start/HostedStartComposer';
import { KindSkillTree } from '../workPicks/KindSkillTree';
import { FactoryProjectSkillList } from '../projectSettings/FactoryProjectSkillList';
import { PinnedAgentSkills } from './PinnedAgentSkills';
import { parseSkillPreview } from './skillDependencies';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';

const preflight = vi.hoisted(() => vi.fn(async () => []));
const projectChecks = vi.hoisted(() => vi.fn<(context: LaunchCheckContext) => Promise<readonly LaunchCheck[]>>());
const open = vi.hoisted(() => vi.fn());
const library = vi.hoisted(() => vi.fn());
vi.mock('../../api', async actual => ({ ...await actual<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({
  useOpenFactorySkillsLibrary: () => open, useOpenFactoryProjectSettings: () => open,
}));
vi.mock('../../lib/skillsStore', async actual => ({ ...await actual<typeof import('../../lib/skillsStore')>(), useSkills: library }));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [] }), models: async () => ({ items: [] }) }, projectResources: () => [],
}));
vi.mock('../../../platform/host', async actual => ({
  ...await actual<typeof import('../../../platform/host')>(),
  factoryLaunch: { supportsEngine: () => true, supportsHostedClaude: () => true,
    preflight, projectChecks, readMemory: async () => null },
}));

const node = (name: string, requires: readonly string[] = []) => ({
  name, layer: 'yours' as const, source_name: 'Yours', version: '1', replaced: ['built_in'] as const, requires,
});
const base: FactorySkillPreview = {
  roots: ['feature', 'build-lite'],
  skills: [node('feature', ['shared-core']), node('build-lite', ['shared-core']), node('shared-core')],
  warnings: [], refusal: null,
};
const marker = { factory_api_version: '0123456789ab', factory_api_markers: ['factory-api-110', 'skill-dependencies'] };
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
function serve(handler: (url: URL) => unknown | Promise<unknown>) {
  vi.mocked(authFetch).mockImplementation(async input => {
    const url = new URL(String(input));
    return json(url.pathname.endsWith('/version') ? marker : await handler(url));
  });
}
function composer(onStart = vi.fn(async () => null)) {
  render(<HostedStartComposer projectId="auth" workKind="feature" flowAgent="build" agent="Build"
    pick={DEFAULT_START_PICK} onPick={() => {}} ready onStart={onStart} failureMessage="Start failed" />);
  return onStart;
}
beforeEach(() => { resetFactoryVersionStoreForTests(); vi.clearAllMocks(); projectChecks.mockResolvedValue([]); });

it.each([
  ['skill_missing', ['build-lite', 'missing-skill'], 'A required skill is missing: missing-skill'],
  ['skill_cycle', ['build-lite', 'helper', 'build-lite'], 'A skill requires itself'],
] as const)('holds the go until a %s is fixed and opens the Skills library', async (code, chain, title) => {
  let preview: FactorySkillPreview = { ...base, refusal: { code, chain, name: chain[chain.length - 1] } };
  serve(url => {
    expect(url.searchParams.get('project_id')).toBe('auth');
    expect(url.searchParams.get('flow_agent')).toBe('build');
    expect(url.searchParams.get('work_kind')).toBe('feature');
    return preview;
  });
  const onStart = composer();
  expect(await screen.findByText(title)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  if (code === 'skill_cycle') expect(screen.getByText(/build-lite → helper → build-lite/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Open the Skills library' }));
  expect(open).toHaveBeenCalledOnce();
  expect(onStart).not.toHaveBeenCalled();
  preview = base;
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
});

it('holds an Anton go when a dependency disappears before Start and skips native terminal checks', async () => {
  let preview = base;
  serve(url => {
    expect(url.searchParams.get('harness')).toBe('anton');
    return preview;
  });
  const onStart = vi.fn();
  render(<HostedStartComposer projectId="anton-project" workKind="feature" flowAgent="build" agent="Build"
    pick={{ ...DEFAULT_START_PICK, harness: 'anton' }} onPick={() => {}} ready onStart={onStart} failureMessage="Start failed" />);
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());

  preview = { ...base, refusal: { code: 'skill_missing', name: 'shared-core', chain: ['build-lite', 'shared-core'] } };
  fireEvent.click(start);
  expect(await screen.findByText('A required skill is missing: shared-core')).toBeVisible();
  expect(start).toBeDisabled();
  expect(onStart).not.toHaveBeenCalled();

  preview = base;
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
  expect(onStart.mock.calls[0][0].harness).toBe('anton');
  expect(preflight).not.toHaveBeenCalled();
  expect(projectChecks).not.toHaveBeenCalled();
});

it('shows an invalid step declaration and lets the user start with Factory steps', async () => {
  serve(() => ({ ...base, warnings: [{ code: 'skill_step_invalid', name: 'build-lite', parent: null }] }));
  const onStart = composer();
  expect(await screen.findByText('build-lite has an invalid step declaration.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
});

it('leaves Start on for an off-project skill and asks for a separate click on a newly over-budget listing', async () => {
  let preview: FactorySkillPreview = { ...base, warnings: [{ code: 'skill_disabled', name: 'other-notes', parent: 'commit-style' }] };
  serve(() => preview);
  const onStart = composer();
  expect(await screen.findByText('commit-style: other-notes is off in this project.')).toBeVisible();
  const button = screen.getByRole('button', { name: 'Start' });
  expect(button).toBeEnabled();
  preview = { ...base, warnings: [{ code: 'skill_catalog_budget', name: 'build-lite', parent: null }] };
  fireEvent.click(button);
  const confirm = await screen.findByRole('button', { name: 'Start anyway' });
  expect(onStart).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
});

it('announces changed warnings when a preview is unavailable and offers a retry', async () => {
  vi.mocked(authFetch).mockResolvedValue(json({ ...marker, factory_api_markers: [] }));
  const onStart = vi.fn(async () => ({ ok: false as const, refusal: { code: 'go_refused' as const, go: 'skill_warnings_changed' as const } }));
  render(<HostedStartComposer projectId="auth" workKind="feature" flowAgent="build" agent="Build"
    pick={DEFAULT_START_PICK} onPick={() => {}} ready onStart={onStart} failureMessage="Start failed" />);
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('The skill warnings changed.');
  fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(onStart).toHaveBeenCalledTimes(2));
});

it.each(['claude_code', 'codex_tab', 'codex_engine', 'anton'] as const)(
  'reviews a changed final-go warning and sends the new revision on the next keyboard Start for %s', async harness => {
    const revision = 'b'.repeat(64);
    let preview: FactorySkillPreview = { ...base, warning_revision: null };
    serve(() => preview);
    const onStart = vi.fn(async () => {
      preview = { ...base, warning_revision: revision, warnings: [{ code: 'skill_depth', name: 'far', parent: 'build-lite' }] };
      return { ok: false as const, refusal: { code: 'go_refused' as const, go: 'skill_warnings_changed' as const } };
    });
    render(<HostedStartComposer projectId="auth" workKind="feature" flowAgent="build" agent="Build"
      pick={{ ...DEFAULT_START_PICK, harness }} onPick={() => {}} ready onStart={onStart} failureMessage="Start failed" />);
    const start = screen.getByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    const confirm = await screen.findByRole('button', { name: 'Start anyway' });
    expect(screen.getByText(/far is more than four steps away/)).toBeVisible();
    expect(onStart).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(confirm, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(2));
    expect(onStart).toHaveBeenLastCalledWith(expect.anything(), null, expect.any(AbortSignal), undefined,
      expect.objectContaining({ skillWarningRevision: revision }));
  },
);

it('shows role edges, winning layers and shared requirements in the kind tree', async () => {
  serve(url => {
    const agent = url.searchParams.get('flow_agent');
    const role = agent === 'build' ? 'build-lite' : agent === 'review' ? 'review-lite' : 'plan-lite';
    return { ...base, roots: ['feature', role], skills: [node('feature'), node(role, ['shared-core']), node('shared-core')] };
  });
  render(<KindSkillTree projectId="auth" revision={0} />);
  expect(await screen.findByText('build-lite')).toBeVisible();
  expect(screen.getByText('review-lite')).toBeVisible();
  expect(screen.getAllByText('shared, loaded once')).toHaveLength(2);
  expect(screen.getAllByText(/Yours.*replaces the built-in/).length).toBeGreaterThan(1);
});

it('expands a shared helper reached closer to the Build root', async () => {
  serve(url => {
    const agent = url.searchParams.get('flow_agent');
    const role = agent === 'build' ? 'build-lite' : agent === 'review' ? 'review-lite' : 'plan-lite';
    const skills = agent === 'start_work'
      ? [node(role, ['first']), node('first', ['second']), node('second', ['third']), node('third', ['shared-core']), node('shared-core', ['in-range'])]
      : agent === 'build' ? [node(role, ['shared-core']), node('shared-core', ['in-range']), node('in-range')] : [node(role)];
    return { ...base, roots: ['feature', role], skills: [node('feature'), ...skills] };
  });
  render(<KindSkillTree projectId="auth" revision={0} />);
  const build = (await screen.findByText('build-lite')).closest('li')!;
  expect(within(build).getByText('in-range')).toBeVisible();
});

it.each(['skill_cycle', 'skill_missing'] as const)('shows the %s under the affected agent in the kind tree', async code => {
  serve(url => {
    const agent = url.searchParams.get('flow_agent');
    if (agent !== 'build') return { ...base, roots: ['feature', agent!], skills: [node('feature'), node(agent!)] };
    const chain = code === 'skill_cycle' ? ['build-lite', 'helper', 'build-lite'] : ['build-lite', 'helper', 'missing-helper'];
    return { ...base, skills: [node('feature'), node('build-lite', ['helper']), node('helper', [chain[2]])],
      refusal: { code, name: chain[2], chain } };
  });
  render(<KindSkillTree projectId="auth" revision={0} />);
  const row = within((await screen.findByText('build-lite')).closest('li')!);
  expect(row.getByText(code === 'skill_cycle' ? /build-lite → helper → build-lite/ : /A required skill is missing: missing-helper/)).toBeVisible();
  expect(row.queryByText('shared, loaded once')).toBeNull();
  expect(row.getByRole('button', { name: 'Open the Skills library' })).toBeVisible();
});

it('opens the expanded project skill in the reader and excludes disabled and other-project entries', async () => {
  library.mockReturnValue({ catalogueStatus: 'loaded', skills: [
    ...['a', 'b', 'c', 'd', 'e'].map(label => ({ label, projects: ['auth'] })),
    { label: 'other', projects: ['billing'] }, { label: 'off', enabledForMe: false },
  ] });
  serve(() => null);
  render(<FactoryProjectSkillList projectName="auth" onOpen={open} openLibrary={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: '+ 1 more' }));
  fireEvent.click(screen.getByRole('button', { name: 'e' }));
  expect(open).toHaveBeenCalledExactlyOnceWith('e');
  expect(screen.queryByText('off')).toBeNull();
  expect(screen.queryByText('other')).toBeNull();
});

it('lists the session manifest, rejects malformed dependencies, and rereads the pins when the agent ends', async () => {
  let skills = [node('pinned-helper')];
  serve(url => { expect(url.pathname).toBe('/api/v1/factory/sessions/agent-B/skills'); return { skills }; });
  const ui = render(<PinnedAgentSkills sessionId="agent-B" ended={false} />);
  expect(within(await screen.findByRole('region', { name: 'Skills loaded at launch' })).getByText('pinned-helper')).toBeVisible();
  expect(() => parseSkillPreview({ ...base, warnings: [{ code: 'other', name: 'x', parent: null }] })).toThrow();
  skills = [node('resumed-helper')];
  ui.rerender(<PinnedAgentSkills sessionId="agent-B" ended={false} launchSeq={2} />);
  expect(await screen.findByText('resumed-helper')).toBeVisible();
  expect(screen.queryByText('pinned-helper')).toBeNull();
  skills = [];
  ui.rerender(<PinnedAgentSkills sessionId="agent-B" ended />);
  await waitFor(() => expect(screen.queryByText('resumed-helper')).toBeNull());
});

it('keeps the source-specific reason when a winning team skill cannot be read', async () => {
  vi.mocked(authFetch).mockImplementation(async input => new URL(String(input)).pathname.endsWith('/version') ? json(marker)
    : new Response(JSON.stringify({ detail: 'skill_unavailable' }), { status: 409, headers: {
      'X-MindsHub-Error-Skill': 'build-lite', 'X-MindsHub-Error-Skill-Layer': 'team', 'X-MindsHub-Error-Skill-Source': 'Engineering',
    } }));
  composer();
  expect(await screen.findByText(/build-lite, a skill from the team skill source Engineering/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
});

it('keeps Start off for a Codex writer without a project repository and offers its project settings', async () => {
  serve(() => base);
  projectChecks.mockResolvedValue([{ code: 'codex_skills_no_repository', level: 'refusal' }]);
  render(<HostedStartComposer projectId="no-repo" workKind="feature" flowAgent="build" agent="Build"
    pick={{ ...DEFAULT_START_PICK, harness: 'codex_tab' }} onPick={() => {}} ready onStart={vi.fn()} failureMessage="Start failed" />);
  expect(await screen.findByText('Add a repository to this project')).toBeVisible();
  expect(screen.queryByText(/Build runs your build-lite/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  expect(open).toHaveBeenCalledWith('no-repo');
  expect(projectChecks).toHaveBeenCalledWith(expect.objectContaining({ flowAgent: 'build', harness: 'codex_tab',
    hasSkillRepository: false, checkouts: [], skillDependencies: true }));
});

it('honors an older sidecar without asking it for the new graph', async () => {
  vi.mocked(authFetch).mockResolvedValue(json({ factory_api_version: 110 }));
  composer();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  expect(vi.mocked(authFetch).mock.calls.some(([path]) => String(path).includes('skill-dependencies'))).toBe(false);
});
