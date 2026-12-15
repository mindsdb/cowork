/*
 * A next-agent ask's skill lines: under "Before <agent> starts", after the
 * start line, one row for each of the agent's skills, the work item's kind's
 * and then its own, that isn't the built-in in the ask's Project. The skill
 * layer read stands in through its hook, so each test sets the answer the
 * card sees.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SkillLayerAnswer, SkillLayerState, WorkKind } from '../../../../shared/factory-contract';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { ask } from '../inbox/inboxFixtures';
import {
  AUTH_ANSWER, AUTH_PROJECT_ID, BUILT_IN, FACTORY_SKILL_SLUGS, MANAGED, layersFor,
} from '../skills/skillLayerFixtures';
import type { SkillLayersLoad, SkillLayersOptions } from '../skills/useSkillLayers';
import { WorkItemStartAsks } from '../start/WorkItemStartAsks';
import { checksTab, openDetails } from './askRowsTesting';
import { FactoryAskCards } from './FactoryAskCards';
import type { FactoryAsk } from './types';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(async () => ({ kind: 'ok', value: {
    held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
  } })),
  checkBranch: vi.fn(async () => ({ ok: false, error: 'unavailable' } as const)),
  supportsHostedClaude: () => true, supportsEngine: () => false, readMemory: async () => null,
  preflight: vi.fn<() => Promise<readonly LaunchCheck[]>>(async () => []),
  readPermission: vi.fn(async () => null), heldSetup: vi.fn(async () => null), launch: vi.fn(),
  agents: async () => [], onOpened: () => () => {},
}));
/* The answer the card's skill layer read gives, and each read it asks for. */
const skillLayers = vi.hoisted(() => ({ dependencies: false, load: { status: 'unavailable' } as SkillLayersLoad, reads: [] as SkillLayersOptions[] }));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [] }), models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn() }));
vi.mock('../start/firstStart', async actual => ({
  ...await actual<typeof import('../start/firstStart')>(), readFirstStart: vi.fn(async () => null), readLaunchOpening: vi.fn(async () => null),
}));
vi.mock('../skills/skillDependencies', async actual => ({
  ...await actual<typeof import('../skills/skillDependencies')>(),
  useSkillDependenciesSupported: () => skillLayers.dependencies,
}));
vi.mock('../skills/useSkillLayers', () => ({
  useSkillLayers: (options: SkillLayersOptions) => {
    skillLayers.reads.push(options);
    return { load: skillLayers.load, reload: () => {} };
  },
}));

const WORK_ITEM_ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const TEAM_KICKOFF = 'Build runs the team’s kickoff-ticket (replaces the built-in).';
const YOUR_FEATURE = 'Build runs your feature (replaces the built-in).';

/* Start work's hand-off to Build on a work item in auth. The proposal
   carries the work item's kind, as the sidecar sends it; null leaves it out,
   as for a work item with no kind. */
function handoff(fields: Partial<FactoryAsk> = {}, kind: WorkKind | null = 'feature'): FactoryAsk {
  return ask('handoff', {
    kind: 'next_agent', session_id: 's1', agent_name: 'Start work', project_id: AUTH_PROJECT_ID, work_item_id: WORK_ITEM_ID, opened_seq: 7,
    summary: 'Start work is done.', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'build', ...(kind && { work_kind: kind }), harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null,
      ultracode: false, start_line: 'Build on work item 3f9a1c2e (feature).', proposed_by_session_id: null, proposed_by_name: null },
    ...fields,
  });
}

/* auth's answer: the team's kickoff-ticket and your own feature win, as on
   the board, with `winners` in place of its own skills. */
function authWith(winners: Readonly<Record<string, SkillLayerState>> = {}): SkillLayerAnswer {
  return { ...AUTH_ANSWER, skills: { ...AUTH_ANSWER.skills, ...winners } };
}

function answer(project: SkillLayerAnswer = authWith()): void {
  skillLayers.load = { status: 'ready', layers: layersFor(project) };
}

function cards(asks: FactoryAsk[]) {
  return <FactoryAskCards asks={asks} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />;
}

/* A skill row's text, which no other line of the card ends with. */
const SKILL_ROW = /^Build runs .* \(replaces the built-in\)\.$/;
/* The skill rows' text, in the order the card shows them. */
const skillRows = (scope: HTMLElement = document.body) => within(scope).queryAllByText(SKILL_ROW).map(row => row.textContent);

beforeEach(() => {
  skillLayers.load = { status: 'unavailable' };
  skillLayers.reads = [];
  skillLayers.dependencies = false;
  host.preflight.mockClear();
});

describe("a next-agent ask's skill lines", () => {
  it('skips the legacy layer read when the sidecar serves dependency previews', async () => {
    skillLayers.dependencies = true;
    render(cards([handoff()]));
    await screen.findByRole('textbox', { name: 'Start line' });
    expect(skillLayers.reads.length).toBeGreaterThan(0);
    expect(skillLayers.reads.every(read => !read.enabled)).toBe(true);
  });

  it("names the work item's kind's skill and Build's own, after the start line", async () => {
    answer();
    render(cards([handoff()]));
    await waitFor(() => expect(skillRows()).toEqual([YOUR_FEATURE, TEAM_KICKOFF]));
    expect(skillLayers.reads.at(-1)).toEqual({ projectId: AUTH_PROJECT_ID, enabled: true });
    /* Each is an info row of the list under the start line. */
    const startLine = screen.getByRole('textbox', { name: 'Start line' });
    for (const row of screen.getAllByText(SKILL_ROW)) {
      expect(row.closest('li')).toHaveClass('factory-launch-checks__check');
      expect(startLine.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("takes the kind from the proposal: its own kind's skill, or none when that skill is the built-in", async () => {
    answer(authWith({ security: MANAGED }));
    const { unmount } = render(cards([handoff({}, 'security')]));
    await waitFor(() => expect(skillRows()).toEqual(['Build runs your organization’s security (replaces the built-in).', TEAM_KICKOFF]));
    unmount();
    render(cards([handoff({}, 'small_fix')]));
    await waitFor(() => expect(skillRows()).toEqual([TEAM_KICKOFF]));
  });

  it('names only the agent’s skill on a proposal with no kind', async () => {
    answer();
    render(cards([handoff({}, null)]));
    await waitFor(() => expect(skillRows()).toEqual([TEAM_KICKOFF]));
  });

  it('shows no line when every skill Build runs is the built-in', async () => {
    answer({ ...AUTH_ANSWER, skills: Object.fromEntries(FACTORY_SKILL_SLUGS.map(slug => [slug, BUILT_IN])) });
    render(cards([handoff()]));
    await screen.findByRole('textbox', { name: 'Start line' });
    expect(skillRows()).toEqual([]);
  });

  it('drops the lines when the user switches the harness to a Codex tab, and shows them again back on Claude Code', async () => {
    answer();
    render(cards([handoff()]));
    await waitFor(() => expect(skillRows()).toEqual([YOUR_FEATURE, TEAM_KICKOFF]));
    await userEvent.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Codex' }));
    await screen.findByRole('button', { name: 'Agents Codex · your sign-in' });
    expect(skillRows()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Agents Codex · your sign-in' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    await waitFor(() => expect(skillRows()).toEqual([YOUR_FEATURE, TEAM_KICKOFF]));
  });

  it('shows no line on a hand-off proposed on a Codex tab', async () => {
    answer();
    render(cards([handoff({ proposal: { flow_agent: 'build', work_kind: 'feature', harness: 'codex_tab', launch_mode: null, model: null, effort: null,
      ultracode: false, start_line: 'Build on work item 3f9a1c2e (feature).', proposed_by_session_id: null, proposed_by_name: null } })]));
    await screen.findByRole('button', { name: 'Agents Codex · your sign-in' });
    expect(skillRows()).toEqual([]);
  });

  it.each([
    ['while the read runs', { status: 'loading' }],
    ['when the read is unavailable', { status: 'unavailable' }],
  ] as const)('shows no line %s', async (_when, load) => {
    skillLayers.load = load;
    render(cards([handoff()]));
    await screen.findByRole('textbox', { name: 'Start line' });
    expect(skillRows()).toEqual([]);
  });

  it("reads nothing for a proposal that isn't a hand-off", async () => {
    answer();
    render(cards([handoff({ handoff: null, kind: 'next_agent', proposal: { ...handoff().proposal!, flow_agent: 'start_work' } })]));
    await screen.findByRole('button', { name: /^Start$/ });
    expect(skillRows()).toEqual([]);
    expect(screen.queryByText(/runs your feature/)).toBeNull();
    expect(skillLayers.reads.every(read => !read.enabled)).toBe(true);
  });

  it("shows the lines in the work item page's Details, on the Before Build starts tab, with the proposal's kind", async () => {
    answer();
    render(<WorkItemStartAsks storeKey="store" workItemId={WORK_ITEM_ID} workItemTitle="Add the retry sync job"
      projectId={AUTH_PROJECT_ID} asks={[handoff()]} answer={vi.fn()} />);
    const details = await openDetails();
    checksTab();
    await waitFor(() => expect(skillRows(screen.getByRole('dialog'))).toEqual([YOUR_FEATURE, TEAM_KICKOFF]));
    expect(details.getByRole('tab', { name: /^Before Build starts/ })).toHaveAttribute('aria-selected', 'true');
  });
});
