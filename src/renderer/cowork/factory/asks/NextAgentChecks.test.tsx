/*
 * What holds the start a sign-off's button leads to, under its buttons, and
 * what the click sends as seen: Plan's sign-off on a small fix, whose Sign
 * off opens Build. The host's checks, the skill preview's route, the project
 * read and the factory version stand in, so each test sets what Build's
 * start would meet.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchCheck, LaunchCheckContext } from '../../../../shared/factory-launch-checks';
import type { PermissionReading } from '../../../../shared/factory-permission';
import type { FactoryVersionResult } from '../factoryVersion';
import { ask, snapshot, workItem } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import type { InboxWorkItem } from '../inbox/inboxModel';
import { closeDetails, openDetails } from './askRowsTesting';
import { FactoryAskCards } from './FactoryAskCards';
import { StageLineContext, type StageLine } from './stageLine';
import { opensNextAgent } from './NextAgentChecks';
import * as signOffStarts from './signOffStarts';
import type { FactoryAsk, NextStagePick, SignOffThen } from './types';

const host = vi.hoisted(() => ({
  previewWorktree: async () => ({ kind: 'ok', value: {
    held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
  } }),
  checkBranch: async () => ({ ok: true, check: { name: 'fix/flaky-login-test', own: false, refusal: null, repositories: [] } }),
  supportsHostedClaude: vi.fn(() => true), supportsEngine: vi.fn(() => true), readMemory: async () => null,
  preflight: vi.fn<(harness?: string) => Promise<readonly LaunchCheck[]>>(),
  projectChecks: vi.fn<(context: LaunchCheckContext) => Promise<readonly LaunchCheck[]>>(),
  readPermission: vi.fn<() => Promise<PermissionReading | null>>(async () => null), heldSetup: async () => null, agents: async () => [], onOpened: () => () => {},
}));
const version = vi.hoisted(() => ({ result: null as FactoryVersionResult | null }));
const project = vi.hoisted(() => vi.fn<() => Promise<{ resources: unknown[] }>>());
const readRoute = vi.hoisted(() => vi.fn<(route: string) => Promise<unknown>>());
const openSettings = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));
vi.mock('../useFactoryVersion', async actual => ({
  ...await actual<typeof import('../useFactoryVersion')>(),
  useFactoryVersion: () => ({ result: version.result, refresh: async () => {} }),
}));
vi.mock('../factoryRead', async actual => ({ ...await actual<typeof import('../factoryRead')>(), readFactoryRoute: readRoute }));
vi.mock('../../code/api', () => ({
  codingApi: { project, models: async () => ({ items: [] }) },
  projectResources: (read: { resources: unknown[] }) => read.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => openSettings, useOpenFactorySkillsLibrary: () => vi.fn() }));
vi.mock('../skills/useSkillLayers', () => ({ useSkillLayers: () => ({ load: { status: 'unavailable' }, reload: () => {} }) }));

const ITEM = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const SERVED: FactoryVersionResult = { kind: 'version', version: '0123456789ab', markers: ['factory-api-110', 'sign-off-next-start', 'skill-dependencies'],
  branch: null, commit: null };
const NEXT_PICK: NextStagePick = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false };
const REPOSITORY: NonNullable<InboxWorkItem['repositories']>[number] = {
  resource_id: 'res-1', repo: 'northwind/web', base_branch: 'main', branch_created_at: null, tier_key: null,
};
const CLONED = { resources: [{ id: 'res-1', kind: 'repository', local_path: '/work/web' }] };
const PREVIEW = { roots: [], skills: [], warnings: [], refusal: null, warning_revision: null };
const REVISION = 'a'.repeat(64);

const SKILLS_OFF: LaunchCheck = { code: 'factory_plugin_disabled', level: 'warning' };
const EFFORT_SET: LaunchCheck = { code: 'effort_env_exported', level: 'warning' };
const SKILLS_OFF_LINE = 'This project’s skills are off. Build starts with Claude Code’s own skills only.';
const EFFORT_LINE = 'Your shell sets CLAUDE_CODE_EFFORT_LEVEL, which overrides the effort picked for Build.';

/* The picks menu's own line for a Codex setting it can't start on. */
const PERMISSION_UNKNOWN = /^Permissions: /;

function signOff(then: Partial<SignOffThen> = {}, fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('sign-off', {
    kind: 'sign_off', grant: null, session_id: 'plan-1', agent_name: 'Plan', project_id: 'p1', work_item_id: ITEM, opened_seq: 16,
    summary: 'Return no cookie when the header is empty.', agent_folder: { path: '/work/web', base_ref: 'main' },
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true, then: {
      next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: NEXT_PICK, ...then,
    } }, ...fields,
  });
}

/* The sign-off as a row, as a card, or as both at once, as a work item's
   page and its agent's page draw it side by side in a split. */
function show({ asked = signOff(), repositories = [REPOSITORY], layouts = ['rows'], onAnswer = vi.fn(async () => {}) }: {
  asked?: FactoryAsk; repositories?: InboxWorkItem['repositories']; layouts?: ('rows' | 'cards')[]; onAnswer?: () => Promise<void>;
} = {}) {
  const page = (served: InboxWorkItem['repositories']) => <InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { id: ITEM, repositories: served })] })}>
    {layouts.map(layout => <section key={layout} aria-label={layout}>
      <FactoryAskCards layout={layout} asks={[asked]} inAgentView={false} onAnswer={onAnswer} onOpenTerminal={vi.fn()} />
    </section>)}
  </InboxSnapshotProvider>;
  const view = render(page(repositories));
  return { ...view, serve: (served: InboxWorkItem['repositories']) => view.rerender(page(served)) };
}

/* The boxes that show: a closed Details keeps its own, hidden. */
const lines = () => [...document.querySelectorAll<HTMLElement>('.factory-ask__next-checks')].filter(box => !box.closest('[hidden]'));
const button = (name: string) => screen.findByRole('button', { name });
const request = () => vi.spyOn(signOffStarts, 'requestSignOffStart');
const shownBy = (spy: ReturnType<typeof request>) => spy.mock.calls.map(([start]) => start.shown);
const pending = <T,>() => new Promise<T>(() => {});

beforeEach(() => {
  version.result = SERVED;
  host.supportsHostedClaude.mockReset().mockReturnValue(true);
  host.supportsEngine.mockReset().mockReturnValue(true);
  host.preflight.mockReset().mockResolvedValue([]);
  host.projectChecks.mockReset().mockResolvedValue([]);
  project.mockReset().mockResolvedValue(CLONED);
  readRoute.mockReset().mockResolvedValue({ kind: 'read', body: PREVIEW });
  host.readPermission.mockReset().mockResolvedValue(null);
  openSettings.mockReset();
});
afterEach(() => { signOffStarts.forgetSignOffStarts(); vi.restoreAllMocks(); });

describe("a warning of the next agent's start, under a sign-off's buttons", () => {
  it("shows its line with its fix's link, turns the button to Start anyway, and sends it as seen", async () => {
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    const sent = request();
    show();
    const start = await button('Start anyway');
    expect(screen.queryByRole('button', { name: 'Start build' })).toBeNull();
    const line = lines()[0];
    expect(line).toHaveTextContent(SKILLS_OFF_LINE);
    /* The button's own description, for a person who tabs to it. */
    expect(start).toHaveAccessibleDescription(expect.stringContaining(SKILLS_OFF_LINE));
    await userEvent.click(within(line).getByRole('button', { name: 'Project settings' }));
    expect(openSettings).toHaveBeenCalledExactlyOnceWith('p1');
    /* The checks are the ones Build's own Start card reads for this pick. */
    expect(host.projectChecks).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'p1', flowAgent: 'build', harness: 'claude_code' }));
    await userEvent.click(start);
    expect(shownBy(sent)).toEqual([{ checks: [SKILLS_OFF], skills: PREVIEW }]);
  });

  it('keeps Start build, with an empty box, where nothing holds the start', async () => {
    const sent = request();
    show();
    await waitFor(() => expect(readRoute).toHaveBeenCalled());
    await act(async () => {});
    expect(lines()[0]).toBeEmptyDOMElement();
    expect(lines()[0]).toHaveAttribute('role', 'status');
    await userEvent.click(await button('Start build'));
    expect(shownBy(sent)).toEqual([{ checks: [], skills: PREVIEW }]);
  });

  it('gives each warning its own line', async () => {
    host.preflight.mockResolvedValue([EFFORT_SET]);
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    show();
    await button('Start anyway');
    expect(within(lines()[0]).getAllByRole('listitem').map(item => item.textContent)).toEqual([EFFORT_LINE, SKILLS_OFF_LINE + 'Project settings']);
  });

  it("shows a skill warning that waits for the person's word, and only informs of one that doesn't", async () => {
    readRoute.mockResolvedValue({ kind: 'read', body: { ...PREVIEW, warning_revision: REVISION, warnings: [{ code: 'skill_step_invalid', name: 'small-fix', parent: null }] } });
    const sent = request();
    const view = show();
    const start = await button('Start anyway');
    expect(lines()[0].querySelector('[data-confirm]')).toHaveTextContent('small-fix has a step declaration that Factory can’t read, so Build would run without the skill’s own steps and stops.');
    await userEvent.click(start);
    expect(shownBy(sent)[0].skills?.warning_revision).toBe(REVISION);
    view.unmount();

    readRoute.mockResolvedValue({ kind: 'read', body: { ...PREVIEW, warnings: [{ code: 'skill_disabled', name: 'review', parent: 'small-fix' }] } });
    show();
    await waitFor(() => expect(lines()[0]).toHaveTextContent('small-fix: review is off in this project.'));
    expect(lines()[0].querySelector('[data-confirm]')).toBeNull();
    expect(await button('Start build')).toBeVisible();
  });
});

describe('the pick in the pill decides the checks', () => {
  it('reads again for Codex, whose own warnings then show and go with the click', async () => {
    const trust: LaunchCheck = { code: 'codex_folder_trust_unknown', level: 'warning' };
    host.preflight.mockImplementation(async harness => harness === 'codex_tab' ? [trust] : []);
    host.projectChecks.mockImplementation(async ({ harness }) => harness === 'codex_tab' ? [] : [SKILLS_OFF]);
    const sent = request();
    show();
    await waitFor(() => expect(lines()[0]).toHaveTextContent(SKILLS_OFF_LINE));
    await userEvent.click(screen.getByRole('button', { name: /’s picks: / }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Build’s picks' })).getByRole('radio', { name: 'Codex · your sign-in' }));
    await waitFor(() => expect(lines()[0]).toHaveTextContent(/^Codex will ask whether to trust this folder/));
    expect(lines()[0]).not.toHaveTextContent(SKILLS_OFF_LINE);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(await button('Start anyway'));
    expect(shownBy(sent)[0].checks).toEqual([trust]);
  });

  it('drops the last pick’s lines, and sends none as seen, until the new pick’s checks answer', async () => {
    host.projectChecks.mockImplementation(({ harness }) => harness === 'codex_tab' ? pending() : Promise.resolve([SKILLS_OFF]));
    const sent = request();
    show();
    await button('Start anyway');
    act(() => signOffStarts.chooseNextPick(signOff(), { ...NEXT_PICK, harness: 'codex_tab', model: 'gpt-6-astra' }));
    expect(lines()[0]).toBeEmptyDOMElement();
    await userEvent.click(await button('Start build'));
    expect(shownBy(sent)).toEqual([signOffStarts.NO_SIGN_OFF_CHECKS]);
  });

  it('reads none of a terminal tab’s checks for the engine', async () => {
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    const sent = request();
    show({ asked: signOff({ next_pick: { ...NEXT_PICK, harness: 'codex_engine', model: 'gpt-6-astra' } }) });
    await waitFor(() => expect(readRoute).toHaveBeenCalled());
    await act(async () => {});
    expect(host.projectChecks).not.toHaveBeenCalled();
    expect(lines()[0]).toBeEmptyDOMElement();
    await userEvent.click(await button('Start build'));
    expect(shownBy(sent)).toEqual([{ checks: [], skills: PREVIEW }]);
  });
});

describe('what counts as shown', () => {
  it.each([
    ['launch checks', () => { host.preflight.mockReturnValue(pending()); }],
    ['skill preview', () => { readRoute.mockReturnValue(pending()); }],
    ['repositories', () => { project.mockReturnValue(pending()); }],
  ])('sends nothing as seen while the %s are still read, and keeps the button’s words', async (_name, hold) => {
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    hold();
    const sent = request();
    show();
    await act(async () => {});
    expect(lines()[0]).toBeEmptyDOMElement();
    await userEvent.click(await button('Start build'));
    expect(shownBy(sent)).toEqual([signOffStarts.NO_SIGN_OFF_CHECKS]);
  });

  it('reads nothing while the snapshot leaves the work item’s repositories out, and reads once they come', async () => {
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    const view = show({ repositories: null });
    await act(async () => {});
    expect(project).not.toHaveBeenCalled();
    expect(host.projectChecks).not.toHaveBeenCalled();
    expect(await button('Start build')).toBeVisible();
    view.serve([REPOSITORY]);
    expect(await button('Start anyway')).toBeVisible();
  });

  it('keeps the lines and what the click sends while a read again, as on focus, is on its way', async () => {
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    const sent = request();
    show();
    await button('Start anyway');
    const line = within(lines()[0]).getByText(SKILLS_OFF_LINE, { exact: false });
    host.preflight.mockReturnValue(pending());
    host.projectChecks.mockReturnValue(pending());
    readRoute.mockReturnValue(pending());
    project.mockReturnValue(pending());
    act(() => { window.dispatchEvent(new Event('focus')); });
    await act(async () => {});
    /* The same element, so its link keeps the focus and no reader hears it twice. */
    expect(within(lines()[0]).getByText(SKILLS_OFF_LINE, { exact: false })).toBe(line);
    await userEvent.click(await button('Start anyway'));
    expect(shownBy(sent)[0].checks).toEqual([SKILLS_OFF]);
  });

  /* Each read alone, with the other two answering what they did. */
  it.each<[string, boolean, () => void, () => void]>([
    ['launch checks', false, () => { host.preflight.mockResolvedValue([EFFORT_SET]); }, () => { host.preflight.mockResolvedValue([]); }],
    ['skill preview', true,
      () => { readRoute.mockResolvedValue({ kind: 'read', body: { ...PREVIEW, warnings: [{ code: 'skill_step_invalid', name: 'small-fix', parent: null }] } }); },
      () => { readRoute.mockResolvedValue({ kind: 'read', body: PREVIEW }); }],
    ['repositories', false, () => { project.mockResolvedValue({ resources: [{ id: 'res-1', kind: 'repository', local_path: null }] }); },
      () => { project.mockResolvedValue(CLONED); }],
  ])('drops a line that a read again of the %s no longer finds', async (_name, skills, hold, clear) => {
    if (!skills) version.result = { ...SERVED, markers: ['factory-api-110', 'sign-off-next-start'] };
    hold();
    show();
    await waitFor(() => expect(lines()[0]).not.toBeEmptyDOMElement());
    clear();
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(lines()[0]).toBeEmptyDOMElement());
    expect(await button('Start build')).toBeVisible();
  });

  it('shows and reads nothing for a sidecar that serves no sign-off-next-start', async () => {
    version.result = { ...SERVED, markers: ['factory-api-110', 'skill-dependencies'] };
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    const sent = request();
    show();
    await act(async () => {});
    expect(host.projectChecks).not.toHaveBeenCalled();
    expect(lines()).toHaveLength(0);
    await userEvent.click(await button('Start build'));
    expect(shownBy(sent)).toEqual([signOffStarts.NO_SIGN_OFF_CHECKS]);
  });
});

/* Signing off starts nothing by itself, so the button stays on and keeps its
   words, and the lines say what the start will wait on, in the Start card's words. */
describe('a refusal or a wait', () => {
  it.each<[string, () => void, string, string | null]>([
    ['a missing CLI', () => { host.preflight.mockResolvedValue([{ code: 'cli_missing', level: 'refusal' }]); },
      "Claude Code isn't installed on this computer Install Claude Code, then retry. Start stays off until Cowork finds it on your shell's PATH.", 'Retry'],
    ["Cowork's service on its way", () => { host.preflight.mockResolvedValue([{ code: 'sidecar_waiting', level: 'wait' }]); }, "Waiting for Cowork's service", 'Retry'],
    ['a refusal over a warning', () => { host.preflight.mockResolvedValue([{ code: 'cli_missing', level: 'refusal' }]); host.projectChecks.mockResolvedValue([SKILLS_OFF]); },
      SKILLS_OFF_LINE, 'Retry'],
    ['a missing skill', () => { readRoute.mockResolvedValue({ kind: 'read', body: { ...PREVIEW, refusal: { code: 'skill_missing', name: 'close', chain: ['small-fix', 'close'] } } }); },
      'A required skill is missing: close', 'Open the Skills library'],
    ['a skill read that failed', () => { readRoute.mockRejectedValue(new Error('offline')); }, 'Couldn’t check the skills for this launch', null],
    ['a repository with no clone here, over a warning', () => {
      project.mockResolvedValue({ resources: [{ id: 'res-1', kind: 'repository', local_path: null }] });
      host.preflight.mockResolvedValue([EFFORT_SET]);
    }, 'Clone this project’s repository', 'Project settings'],
    ['a project Cowork couldn’t read', () => { project.mockRejectedValue(new Error('offline')); }, 'Couldn’t read this project’s repositories', 'Try again'],
    ['a computer that runs no terminal tab', () => { host.supportsHostedClaude.mockReturnValue(false); }, 'Pick Codex · MindsHub or Anton for Build on this card to start it on this computer.', null],
  ])('shows %s under the buttons, with Start build on and in its own words', async (_name, hold, words, fix) => {
    hold();
    show();
    await waitFor(() => expect(lines()[0]).not.toBeEmptyDOMElement());
    expect(lines()[0]).toHaveTextContent(words);
    if (fix) expect(within(lines()[0]).getByRole('button', { name: fix })).toBeVisible();
    /* One line of the box, never a card or an alert of its own. */
    expect(lines()[0].querySelector('.factory-launch-checks__card')).toBeNull();
    expect(within(lines()[0]).queryByRole('alert')).toBeNull();
    const start = await button('Start build');
    expect(start).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Start anyway' })).toBeNull();
  });

  it('keeps Start build for a warning on a harness this computer can’t run, since a click can’t start it', async () => {
    host.supportsEngine.mockReturnValue(false);
    readRoute.mockResolvedValue({ kind: 'read', body: { ...PREVIEW, warning_revision: REVISION, warnings: [{ code: 'skill_step_invalid', name: 'small-fix', parent: null }] } });
    show({ asked: signOff({ next_pick: { ...NEXT_PICK, harness: 'codex_engine', model: 'gpt-6-astra' } }) });
    await waitFor(() => expect(lines()[0]).toHaveTextContent('small-fix has a step declaration'));
    expect(await button('Start build')).toBeEnabled();
  });

  it('shows no terminal tab note for a pick that runs without one', async () => {
    host.supportsHostedClaude.mockReturnValue(false);
    const asked = (harness: 'claude_code' | 'codex_engine') => signOff({ next_pick: { ...NEXT_PICK, harness, model: null } });
    const { unmount } = show({ asked: asked('claude_code') });
    await waitFor(() => expect(lines()[0]).toHaveTextContent('Start stays off for Claude · your sign-in.'));
    unmount();
    show({ asked: asked('codex_engine') });
    await waitFor(() => expect(readRoute).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(lines()[0]).toBeEmptyDOMElement();
  });

  it('reads the checks again from a line’s Retry', async () => {
    host.preflight.mockResolvedValue([{ code: 'cli_missing', level: 'refusal' }]);
    show();
    const retry = await button('Retry');
    host.preflight.mockResolvedValue([]);
    await userEvent.click(retry);
    await waitFor(() => expect(lines()[0]).toBeEmptyDOMElement());
  });
});

describe('every copy of the sign-off', () => {
  it('shows the same line and the same button in a row and on a card at once', async () => {
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    show({ layouts: ['rows', 'cards'] });
    for (const layout of ['rows', 'cards']) {
      const copy = within(screen.getByRole('region', { name: layout }));
      expect(await copy.findByRole('button', { name: 'Start anyway' })).toBeVisible();
    }
    expect(lines()).toHaveLength(2);
    for (const line of lines()) expect(line).toHaveTextContent(SKILLS_OFF_LINE);
    /* A pick made in one copy is every copy's, and so are its checks. */
    host.projectChecks.mockResolvedValue([]);
    act(() => signOffStarts.chooseNextPick(signOff(), { ...NEXT_PICK, harness: 'codex_tab', model: 'gpt-6-astra' }));
    await waitFor(() => expect(lines().every(line => line.childElementCount === 0)).toBe(true));
    expect(screen.getAllByRole('button', { name: 'Start build' })).toHaveLength(2);
  });

  it("draws under the work item page's stage line, and nothing of it at the line's end", async () => {
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    const end = document.body.appendChild(document.createElement('div'));
    const under = document.body.appendChild(document.createElement('div'));
    const asked = signOff();
    const stageLine: StageLine = { ask: asked, end, under, openDetails: { current: null } };
    const view = render(<InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { id: ITEM, repositories: [REPOSITORY] })] })}>
      <StageLineContext.Provider value={stageLine}>
        <FactoryAskCards layout="rows" asks={[asked]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />
      </StageLineContext.Provider>
    </InboxSnapshotProvider>);
    const start = await within(end).findByRole('button', { name: 'Start anyway' });
    expect(under).toHaveTextContent(SKILLS_OFF_LINE);
    /* The one box that shows, so the line's end holds the buttons alone. */
    expect(lines().map(line => line.parentElement)).toEqual([under]);
    expect(start).toHaveAccessibleDescription(expect.stringContaining(SKILLS_OFF_LINE));
    view.unmount();
    end.remove();
    under.remove();
  });

  it('shows the line once in Details, whose own button points at it', async () => {
    host.projectChecks.mockResolvedValue([SKILLS_OFF]);
    show();
    await button('Start anyway');
    const details = await openDetails();
    expect(details.getAllByText(SKILLS_OFF_LINE, { exact: false })).toHaveLength(1);
    /* The row's own box, behind the popup, and the popup's. */
    expect(new Set(lines().map(line => line.id)).size).toBe(2);
    expect(details.getByRole('button', { name: 'Start anyway' })).toHaveAccessibleDescription(expect.stringContaining(SKILLS_OFF_LINE));
    await closeDetails();
    expect(lines()).toHaveLength(1);
  });
});

/* A Codex setting that Codex won't start on is a launch check and makes the
   permission reading unknown too, so the picks menu leaves out its own line. */
it('names a Codex setting that holds the start once, under the buttons, and leaves the picks menu’s line to every other reading', async () => {
  const setting: LaunchCheck = { code: 'codex_config_retired_setting', level: 'refusal',
    detail: { file: '/Users/alex/.codex/config.toml', key: 'profile', setting: 'profile = "work"', fix: 'remove' } };
  host.readPermission.mockResolvedValue({ harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null,
    unknown: 'legacy_profile', adminFile: null, managed: null, configFile: '/Users/alex/.codex/config.toml', codexHomeFromEnv: false });
  const codex = signOff({ next_pick: { ...NEXT_PICK, harness: 'codex_tab', model: 'gpt-6-astra' } });
  const menu = async () => {
    await userEvent.click(screen.getByRole('button', { name: /’s picks: / }));
    return within(await screen.findByRole('dialog', { name: 'Build’s picks' })).getByRole('group', { name: 'Before Build starts' });
  };
  const { unmount } = show({ asked: codex });
  await waitFor(() => expect(host.readPermission).toHaveBeenCalled());
  expect(await within(await menu()).findByText(PERMISSION_UNKNOWN)).toBeVisible();
  unmount();
  /* The checks' shared store lets the last card's answer go a tick later. */
  await act(async () => {});

  host.preflight.mockResolvedValue([setting]);
  show({ asked: codex });
  await waitFor(() => expect(lines()[0]).toHaveTextContent('profile = "work"'));
  const before = await menu();
  await within(before).findByRole('textbox', { name: 'Branch' });
  expect(within(before).queryByText(PERMISSION_UNKNOWN)).toBeNull();
});

describe('opensNextAgent', () => {
  it.each<[string, FactoryAsk, boolean]>([
    ['an open sign-off that opens Build', signOff(), true],
    ['an answered one', signOff({}, { state: 'answered' }), false],
    ['a sign-off that opens a draft PR', signOff({ next_agent: null, goes_on: 'draft_pr' }), false],
    ['another kind of ask', ask('question', { kind: 'question' }), false],
  ])('answers %s: %s', (_name, asked, opens) => {
    expect(opensNextAgent(asked)).toBe(opens);
  });
});
