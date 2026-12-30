import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTranslator } from '../../../lib/i18n';
import { authFetch } from '../../api';
import type { LaunchCheck, LaunchCheckContext } from '../../../../shared/factory-launch-checks';
import type { FactorySkillPreview } from '../../../../shared/factory-contract';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import { ask, workItemUuid } from '../inbox/inboxFixtures';
import { DEFAULT_START_PICK } from '../start/StartPicks';
import { forgetStartRecords } from '../start/startRecord';
import { RefusalCard } from '../launch/LaunchChecks';
import { HostedStartComposer } from '../start/HostedStartComposer';
import { KindSkillTree } from '../workPicks/KindSkillTree';
import { FactoryProjectSkillList } from '../projectSettings/FactoryProjectSkillList';
import { PinnedAgentSkills } from './PinnedAgentSkills';
import { AGENT_SKILLS, KIND_SKILLS } from './skillLayerFixtures';
import { declaredStageSteps, parseSkillPreview, refusedStepsReasonKey, stepsReasonKey, takesStageSteps } from './skillDependencies';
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
    preflight, projectChecks, readMemory: async () => null, readPermission: async () => null,
    previewWorktree: async () => ({ kind: 'ok', value: { held_by: null, holder_session_id: null, holder_busy: false, holder_background: false,
      holder_state_since: null, uncommitted: [], ports: {} } }) },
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
beforeEach(() => { resetFactoryVersionStoreForTests(); forgetStartRecords(); vi.clearAllMocks(); projectChecks.mockResolvedValue([]); });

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

it.each([
  ['a step declaration that can’t be read', { code: 'skill_step_invalid', name: 'build-lite', parent: null, reason: 'repeated' },
    'build-lite has a step declaration that Factory can’t read, so Build would run without the skill’s own steps and stops. Two steps have the same id.'],
  ['a declaration whose reason this build doesn’t know', { code: 'skill_step_invalid', name: 'build-lite', parent: null, reason: 'new_rule' },
    'build-lite has a step declaration that Factory can’t read, so Build would run without the skill’s own steps and stops.'],
  ['a stop on an id Factory keeps', { code: 'skill_stop_reserved', name: 'build-lite', parent: 'draft' },
    'Factory keeps the id draft for its own step, so Build leaves out the stop that build-lite declares under it.'],
] as const)('holds Start on %s until the person confirms it, and sends the revision they confirmed', async (_case, warning, line) => {
  const revision = 'c'.repeat(64);
  serve(() => ({ ...base, warning_revision: revision, warnings: [warning] }));
  const onStart = composer();
  const confirm = await screen.findByRole('button', { name: 'Start anyway' });
  expect(screen.getByText(line)).toBeVisible();
  expect(onStart).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
  expect(onStart).toHaveBeenCalledWith(expect.anything(), null, expect.any(AbortSignal), undefined,
    expect.objectContaining({ skillWarningRevision: revision }));
});

/* An ask that hands off to Review, whose skill has a step declaration Factory can't read. */
async function heldRow() {
  serve(() => ({ ...base, warning_revision: 'c'.repeat(64), warnings: [{ code: 'skill_step_invalid', name: 'build-lite', parent: null, reason: 'marker' }] }));
  const onAnswer = vi.fn(async () => {});
  const next = ask('next', { kind: 'next_agent', project_id: 'auth', work_item_id: workItemUuid(12), agent_name: null, summary: 'Start Review?',
    answerable_in: ['inbox'], opened_seq: 37, handoff: { kind: 'next', flow_agent: 'build', report_written: false }, proposal: {
    flow_agent: 'review', work_kind: 'feature', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
    start_line: 'Review the branch.', proposed_by_session_id: null, proposed_by_name: null,
  } });
  render(<FactoryAskCards layout="rows" asks={[next]} onAnswer={onAnswer} onOpenTerminal={vi.fn()} />);
  const row = screen.getByRole('group', { name: /Start Review/ });
  await waitFor(() => expect(within(row).getByRole('button', { name: /^Start/ })).toBeEnabled());
  return { row, onAnswer };
}
const HELD_LINE = /build-lite has a step declaration that Factory can’t read/;

it.each([
  ['its Start', async (row: HTMLElement) => { await userEvent.click(within(row).getByRole('button', { name: /^Start/ })); }],
  ['Ctrl+Enter', async (row: HTMLElement) => { within(row).getByRole('button', { name: /^Start/ }).focus(); await userEvent.keyboard('{Control>}{Enter}{/Control}'); }],
])('opens the warning from an ask’s row on %s, and starts only on Start anyway', async (_case, press) => {
  const { row, onAnswer } = await heldRow();
  await press(row);
  const details = within(await screen.findByRole('dialog'));
  expect(details.getByText(HELD_LINE)).toBeVisible();
  expect(onAnswer).not.toHaveBeenCalled();
  await userEvent.click(details.getByRole('button', { name: /^Start anyway/ }));
  await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
});

it.each([
  ['Start', async (start: HTMLElement) => { await userEvent.click(start); }],
  ['Ctrl+Enter', async (start: HTMLElement) => { start.focus(); await userEvent.keyboard('{Control>}{Enter}{/Control}'); }],
])('opens the warning’s tab on %s while Details shows the hand-off, and starts only on Start anyway', async (_case, press) => {
  const { row, onAnswer } = await heldRow();
  await userEvent.click(within(row).getByText('Details'));
  const details = within(await screen.findByRole('dialog'));
  expect(details.getByText(HELD_LINE)).not.toBeVisible();
  await press(details.getByRole('button', { name: /^Start/ }));
  expect(details.getByText(HELD_LINE)).toBeVisible();
  expect(onAnswer).not.toHaveBeenCalled();
  await userEvent.click(details.getByRole('button', { name: /^Start anyway/ }));
  await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
});

it("opens the warning's tab before a refusal's Retry runs", async () => {
  serve(() => ({ ...base, warning_revision: 'c'.repeat(64), warnings: [{ code: 'skill_step_invalid', name: 'build-lite', parent: null, reason: 'marker' }] }));
  const [retry, onShowChecks, onState] = [vi.fn(), vi.fn(), vi.fn()];
  const card = (showChecks: boolean) => <HostedStartComposer projectId="auth" workKind="feature" flowAgent="build" agent="Build" pick={DEFAULT_START_PICK}
    onPick={() => {}} ready onStart={vi.fn()} failureMessage="Start failed" details={{ showChecks, onShowChecks, lead: null, onState }}
    summary={<RefusalCard title="No connection" body="Why." action={{ label: 'Retry', onClick: retry }} />} />;
  const view = render(card(false));
  await waitFor(() => expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ confirms: true, refused: 1 })));
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect([onShowChecks, retry].map(call => call.mock.calls.length)).toEqual([1, 0]);
  view.rerender(card(true));
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect([onShowChecks, retry].map(call => call.mock.calls.length)).toEqual([1, 1]);
});

it('asks for a separate click when a stop is lost between the card’s read and the Start', async () => {
  let preview: FactorySkillPreview = { ...base, warning_revision: null };
  serve(() => preview);
  const onStart = composer();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  preview = { ...base, warning_revision: 'c'.repeat(64), warnings: [{ code: 'skill_step_invalid', name: 'build-lite', parent: null }] };
  fireEvent.click(start);
  expect(await screen.findByRole('button', { name: 'Start anyway' })).toBeVisible();
  expect(onStart).not.toHaveBeenCalled();
});

it.each([
  ['a work step on an id Factory keeps', { code: 'skill_step_reserved', name: 'build-lite', parent: 'code' },
    'build-lite declares a step with the id code, which Factory keeps for its own steps, so Build ignores the declared step.'],
  ['steps Build doesn’t read', { code: 'skill_steps_unused', name: 'feature', parent: null },
    'feature declares steps that Build doesn’t use. Only the skill that Plan, Build or Review runs can add steps.'],
] as const)('says so for %s, and leaves Start as it was', async (_case, warning, line) => {
  serve(() => ({ ...base, warning_revision: null, warnings: [warning] }));
  const onStart = composer();
  expect(await screen.findByText(line)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
});

describe('a warning whose code this build doesn’t know', () => {
  const unknown = { code: 'skill_new_rule', name: 'build-lite', parent: null };
  const LINE = 'build-lite has a warning that this version of Cowork can’t show. Update Cowork to see it.';

  it('shows a general line and leaves Start on where the sidecar holds nothing', async () => {
    serve(() => ({ ...base, warning_revision: null, warnings: [unknown] }));
    const onStart = composer();
    expect(await screen.findByText(LINE)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
  });

  it('asks for the confirmation that the sidecar’s revision stands for, also when it arrives after the card’s read', async () => {
    const revision = 'd'.repeat(64);
    let preview: unknown = { ...base, warning_revision: null };
    serve(() => preview);
    const onStart = composer();
    const start = screen.getByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).toBeEnabled());
    preview = { ...base, warning_revision: revision, warnings: [unknown] };
    fireEvent.click(start);
    const confirm = await screen.findByRole('button', { name: 'Start anyway' });
    expect(screen.getByText(LINE)).toBeVisible();
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
    expect(onStart).toHaveBeenCalledWith(expect.anything(), null, expect.any(AbortSignal), undefined,
      expect.objectContaining({ skillWarningRevision: revision }));
  });

  it('asks again when one joins a warning the person already saw', async () => {
    const known = { code: 'skill_depth', name: 'far', parent: 'build-lite' };
    let preview: unknown = { ...base, warning_revision: 'a'.repeat(64), warnings: [known] };
    serve(() => preview);
    const onStart = composer();
    const confirm = await screen.findByRole('button', { name: 'Start anyway' });
    preview = { ...base, warning_revision: 'b'.repeat(64), warnings: [known, unknown] };
    fireEvent.click(confirm);
    expect(await screen.findByText(LINE)).toBeVisible();
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Start anyway' }));
    await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
  });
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
    fireEvent.keyDown(confirm, { key: 'Enter', ctrlKey: true });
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
  expect(() => parseSkillPreview({ ...base, warnings: [{ code: 'skill_depth', parent: null }] })).toThrow();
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

it('has a sentence for each reason of the sidecar’s StepsError, and none for another', () => {
  const codes = ['id', 'label', 'marker', 'repeated', 'too_long', 'too_many', 'one_line', 'order', 'reserved'];
  const translate = sharedTranslator('factorySkills');
  const sentences = codes.map(code => {
    const key = refusedStepsReasonKey('stage_steps_' + code);
    expect(key).toBe(stepsReasonKey(code));
    return translate(key!);
  });
  expect(new Set(sentences).size).toBe(codes.length);
  for (const sentence of sentences) expect(sentence).toMatch(/^[A-Z].*\.$/);
  expect([stepsReasonKey('new_rule'), stepsReasonKey(null), stepsReasonKey(undefined)]).toEqual([null, null, null]);
  expect([refusedStepsReasonKey('value_error'), refusedStepsReasonKey('id'), refusedStepsReasonKey(undefined)]).toEqual([null, null, null]);
});

it('takes steps on every skill but the kinds of work’s and the Debug, PR review and Answer agents’', () => {
  const { start_work, build, review, debug, pr_review, answer } = AGENT_SKILLS;
  for (const name of [...Object.values(KIND_SKILLS), debug, pr_review, answer]) {
    expect(takesStageSteps(name), name).toBe(false);
    expect(takesStageSteps('cowork-factory:' + name), name).toBe(false);
  }
  for (const name of [start_work, build, review, 'build-lite', 'weekly-report', '']) expect(takesStageSteps(name), name).toBe(true);
});

describe('the step declaration in a SKILL.md', () => {
  const file = (frontmatter: string) => '---\nname: start-work\ndescription: Plan it.\n' + frontmatter + '\n---\nPlan the work.\n';

  it.each([
    ['double quotes', 'metadata:\n  cowork.steps: "design: Design (stop), risks: Risks"', 'design: Design (stop), risks: Risks'],
    ['single quotes with a comment', "metadata:\n  cowork.steps: 'design: The team''s design (stop)' # asks", "design: The team's design (stop)"],
    ['a folded block with a key after it', 'metadata:\n  cowork.steps: >\n    design: Design (stop),\n    risks: Risks\n  version: "3"',
      'design: Design (stop), risks: Risks'],
    ['a flow mapping', 'metadata: {cowork.steps: "design: Design (stop)"}', 'design: Design (stop)'],
    ['the top level', 'cowork.steps: "design: Design (stop)"', 'design: Design (stop)'],
    ['metadata before the top level', 'cowork.steps: "risks: Risks"\nmetadata:\n  cowork.steps: "design: Design (stop)"', 'design: Design (stop)'],
    ['a repeated key', 'metadata:\n  cowork.steps: "risks: Risks"\n  cowork.steps: "design: Design (stop)"', 'design: Design (stop)'],
    ['an empty string', 'metadata:\n  cowork.steps: ""', ''],
    ['an empty value', 'metadata:\n  cowork.steps:', ''],
    ['no declaration', 'metadata:\n  cowork.builtin: "start-work"', null],
    ['no metadata', 'license: MIT', null],
    ['frontmatter that is no YAML', 'metadata:\n  cowork.steps: design: Design (stop)', null],
  ])('reads %s', async (_case, frontmatter, expected) => {
    expect(await declaredStageSteps(file(frontmatter))).toBe(expected);
  });

  it('reads none from a file with no frontmatter', async () => {
    expect(await declaredStageSteps('cowork.steps: "design: Design (stop)"\n')).toBeNull();
    expect(await declaredStageSteps('')).toBeNull();
  });
});
