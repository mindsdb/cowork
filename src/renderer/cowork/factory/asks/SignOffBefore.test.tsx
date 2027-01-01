/*
 * "Before Build starts" in a sign-off's picks menu, and the primary it keeps
 * off: Plan's sign-off on a small fix, whose Sign off opens Build. The host,
 * the factory version read and the skill layer read stand in, so each test
 * sets what the menu reads.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { QUEUED_START_MARKER, type CancelQueuedStartResult } from '../../../../shared/factory-queued-start';
import type { ClaudePermissionReading, CodexPermissionReading, PermissionReading } from '../../../../shared/factory-permission';
import type { FactoryVersionResult } from '../factoryVersion';
import { ask, snapshot, workItem } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { AUTH_ANSWER, AUTH_PROJECT_ID, layersFor } from '../skills/skillLayerFixtures';
import type { SkillLayersLoad } from '../skills/useSkillLayers';
import { FactoryAskCard } from './FactoryAskCard';
import * as signOffStarts from './signOffStarts';
import type { FactoryAsk, NextStagePick, SignOffThen } from './types';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(async () => ({ kind: 'ok', value: {
    held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [],
    ports: { WEB_PORT: 41020, API_PORT: 41021 },
  } })),
  checkBranch: vi.fn(async () => ({ ok: true, check: { name: 'fix/flaky-login-test', own: false, refusal: null, repositories: [] } })),
  supportsHostedClaude: () => true, supportsEngine: () => true, readMemory: async () => null,
  preflight: vi.fn<(harness?: string) => Promise<readonly LaunchCheck[]>>(async () => []), projectChecks: async () => [],
  readPermission: vi.fn<(target: { harness: string; workingFolder: string | null; baseRef: string | null }) => Promise<PermissionReading | null>>(async () => null),
  heldSetup: vi.fn(async () => null), agents: async () => [], onOpened: () => () => {},
  cancelQueuedStart: undefined as (() => Promise<CancelQueuedStartResult>) | undefined,
}));
const version = vi.hoisted(() => ({ result: null as FactoryVersionResult | null }));
const skillLayers = vi.hoisted(() => ({ load: { status: 'unavailable' } as SkillLayersLoad }));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));
vi.mock('../useFactoryVersion', async actual => ({
  ...await actual<typeof import('../useFactoryVersion')>(),
  useFactoryVersion: () => ({ result: version.result, refresh: async () => {} }),
}));
vi.mock('../skills/skillDependencies', async actual => ({
  ...await actual<typeof import('../skills/skillDependencies')>(), useSkillDependenciesSupported: () => false,
}));
vi.mock('../skills/useSkillLayers', () => ({ useSkillLayers: () => ({ load: skillLayers.load, reload: () => {} }) }));

const ITEM = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const SERVED: FactoryVersionResult = { kind: 'version', version: '0123456789ab', markers: ['factory-api-110', 'sign-off-next-start'], branch: null, commit: null };
const OLDER: FactoryVersionResult = { ...SERVED, markers: ['factory-api-110'] };
const CLAUDE_HEAD = 'Build on work item 3f9a1c2e (small fix). Read it with work_item_get for 3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f.';
const CODEX_HEAD = 'Build on work item 3f9a1c2e (small fix). Use the cowork MCP tools: work_item_get 3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f.';
const NEXT_PICK: NextStagePick = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false };
const FOLDER = { path: '/Users/alex/work/app', base_ref: 'staging' };

function reading(fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading {
  return { harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false, ...fields };
}

/* A Codex reading whose own settings skip Codex's asks, which the Mode's start outranks. */
const CODEX_SKIPS_ASKS: CodexPermissionReading = { harness: 'codex_tab', approvalPolicy: 'never', sandboxMode: 'danger-full-access', defaultPermissions: null,
  unknown: null, adminFile: null, managed: null, configFile: '/Users/dev/.codex/config.toml',
  codexHomeFromEnv: false };

function signOff(then: Partial<SignOffThen> = {}, project = 'p1'): FactoryAsk {
  return ask('sign-off', {
    kind: 'sign_off', grant: null, session_id: 'plan-1', agent_name: 'Plan', project_id: project, work_item_id: ITEM, opened_seq: 16,
    summary: 'Return no cookie when the header is empty.', agent_folder: FOLDER,
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true, then: {
      next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: NEXT_PICK,
      next_start_line_heads: { claude_code: CLAUDE_HEAD, codex_tab: CODEX_HEAD }, ...then,
    } },
  });
}

function card(asked: FactoryAsk = signOff(), kind: 'small_fix' | 'feature' = 'small_fix') {
  return <InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { id: ITEM, project_id: asked.project_id, work_kind: kind, mode: 'manual' })] })}>
    <FactoryAskCard ask={asked} workItemMode="manual" onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />
  </InboxSnapshotProvider>;
}

const pill = () => screen.getByRole('button', { name: /’s picks: / });
const primary = () => screen.getByRole('button', { name: 'Start build' });
async function openMenu() {
  await userEvent.click(pill());
  return within(await screen.findByRole('dialog', { name: 'Build’s picks' }));
}

beforeEach(() => {
  version.result = SERVED;
  skillLayers.load = { status: 'unavailable' };
  host.readPermission.mockReset().mockResolvedValue(reading());
  host.previewWorktree.mockReset();
  host.checkBranch.mockClear();
  host.cancelQueuedStart = undefined;
});
afterEach(() => { signOffStarts.forgetSignOffStarts(); });

describe("Before Build starts in a sign-off's picks menu", () => {
  it('shows the branch line, its name read-only, the mode line, the ports and the start line, as D-NextMore-AskFirst draws them', async () => {
    render(card());
    const menu = await openMenu();
    const group = menu.getByRole('group', { name: 'Before Build starts' });
    expect(within(group).getByText('Build gets its own branch and its own copy of the code to work in.')).toBeVisible();
    const name = within(group).getByRole('textbox', { name: 'Branch' });
    await waitFor(() => expect(name).toHaveValue('fix/flaky-login-test'));
    expect(name).toHaveAttribute('readonly');
    expect(await within(group).findByText('Build starts in Claude Code’s default mode, so its permission asks come to the Inbox.')).toBeVisible();
    const ports = await within(group).findByText('WEB_PORT 41020', { selector: 'code' });
    expect(ports.closest('p')).toHaveTextContent(/^Ports: WEB_PORT 41020 and API_PORT 41021, free for this worktree\.$/);
    expect(within(group).getByText(CLAUDE_HEAD)).toBeVisible();
    expect(within(group).getByRole('button', { name: 'Copy' })).toBeVisible();
    /* The preview is the sign-off's own opening, for the agent its Sign off opens, with no part. */
    expect(host.previewWorktree).toHaveBeenCalledWith({ ask_id: 'sign-off', opened_seq: 16, work_item_id: ITEM, flow_agent: 'build' });
    /* The reading is the folder the next agent starts in, which the sidecar names on the sign-off. */
    expect(host.readPermission).toHaveBeenCalledWith({ harness: 'claude_code', workingFolder: FOLDER.path, baseRef: FOLDER.base_ref });
    expect(primary()).toBeEnabled();
  });

  it('says that Build waits for the agent in the folder where its Start queues, and asks the person to wait where it can’t', async () => {
    const busy = { kind: 'ok', value: { held_by: 'review-12', holder_session_id: 'review', holder_busy: true, holder_background: false, holder_state_since: null,
      uncommitted: [], ports: {} } };
    host.previewWorktree.mockImplementation(async () => busy as unknown as Awaited<ReturnType<typeof host.previewWorktree>>);
    const view = render(card());
    expect(await (await openMenu()).findByText('review-12 is working in this branch’s folder. Start when it’s idle.')).toBeVisible();
    view.unmount();
    version.result = { ...SERVED, markers: [...(SERVED.markers ?? []), QUEUED_START_MARKER] };
    host.cancelQueuedStart = async () => ({ ok: true });
    render(card());
    const menu = await openMenu();
    expect(await menu.findByText('review-12 is still working in this folder. Build starts when review-12 is idle.')).toBeVisible();
    expect(menu.queryByText(/Start when it’s idle/)).toBeNull();
  });

  it("shows the start line for the harness the pill picks", async () => {
    render(card());
    const menu = await openMenu();
    expect(menu.getByText(CLAUDE_HEAD)).toBeVisible();
    await userEvent.click(menu.getByRole('radio', { name: 'Codex · your sign-in' }));
    await waitFor(() => expect(menu.getByText(CODEX_HEAD)).toBeVisible());
    expect(menu.queryByText(CLAUDE_HEAD)).toBeNull();
  });

  it("names Build's skills as plain lines after the start line, as D-NextMore-Line draws them", async () => {
    skillLayers.load = { status: 'ready', layers: layersFor(AUTH_ANSWER) };
    render(card(signOff({}, AUTH_PROJECT_ID), 'feature'));
    const group = (await openMenu()).getByRole('group', { name: 'Before Build starts' });
    const lines = within(group).getAllByText(/^Build runs .* \(replaces the built-in\)\.$/);
    expect(lines.map(line => line.textContent)).toEqual([
      'Build runs your feature (replaces the built-in).', 'Build runs the team’s kickoff-ticket (replaces the built-in).',
    ]);
    const start = within(group).getByText(CLAUDE_HEAD);
    expect(start.compareDocumentPosition(lines[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the picks alone, and keeps Start build on, for a sidecar that serves no sign-off-next-start', async () => {
    version.result = OLDER;
    host.readPermission.mockResolvedValue(reading({ unreadable: { scope: 'user', problem: 'not_json' } }));
    render(card());
    const menu = await openMenu();
    expect(menu.getByRole('radiogroup', { name: 'Who runs Build' })).toBeVisible();
    expect(menu.queryByRole('group', { name: 'Before Build starts' })).toBeNull();
    expect(host.previewWorktree).not.toHaveBeenCalled();
    expect(host.readPermission).not.toHaveBeenCalled();
    expect(primary()).toBeEnabled();
  });

  it("names how the Mode starts a Codex pick, over the user's own settings, offers no pick beside it, and sends no ask_first", async () => {
    host.readPermission.mockImplementation(async ({ harness }) => harness === 'codex_tab' ? CODEX_SKIPS_ASKS : reading());
    const request = vi.spyOn(signOffStarts, 'requestSignOffStart');
    render(card());
    const menu = await openMenu();
    await userEvent.click(menu.getByRole('radio', { name: 'Codex · your sign-in' }));
    expect(await menu.findByText('Build asks before it runs anything outside its sandbox, except what your own Codex rules allow. Its asks come to the Inbox.')).toBeVisible();
    expect(menu.queryByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(primary());
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pick: expect.objectContaining({ harness: 'codex_tab' }) }));
    expect(request.mock.calls[0][0].pick).not.toHaveProperty('ask_first');
  });
});

/* Both ways: the base had no gate, so the head turns Start build off only
   where the next agent's own Claude Code settings read as unknown, and
   leaves it on for every other reading and harness. */
describe('Start build, by the next agent\'s settings', () => {
  it.each<[string, Partial<NextStagePick>, PermissionReading | null, boolean]>([
    ['a valid user file', {}, reading(), true],
    ['invalid JSON in the user file', {}, reading({ unreadable: { scope: 'user', problem: 'not_json' } }), false],
    ['no user file', {}, null, true],
    ['an unreadable file in the folder', {}, reading({ unreadable: { scope: 'local', problem: 'unreadable' } }), false],
    ['a Codex pick', { harness: 'codex_tab' }, null, true],
    ['an Anton pick', { harness: 'anton' }, null, true],
  ])('with %s, is %s', async (_case, pick, read, on) => {
    host.readPermission.mockResolvedValue(read);
    render(card(signOff({ next_pick: { ...NEXT_PICK, ...pick } })));
    if (pick.harness === 'anton') expect(host.readPermission).not.toHaveBeenCalled();
    else await waitFor(() => expect(host.readPermission).toHaveBeenCalled());
    if (on) {
      /* Once the read answered, Start build stays on. */
      await act(async () => {});
      expect(primary()).toBeEnabled();
    } else {
      await waitFor(() => expect(primary()).toBeDisabled());
      const menu = await openMenu();
      const line = menu.getByText(/^Permissions: unknown, since/).closest('li');
      expect(line).toHaveAttribute('data-level', 'warning');
      /* It leads, above the mode line it makes unsure (D-NextMore-SettingsUnknown-eng5324). */
      const mode = menu.getByText('Build starts in Claude Code’s default mode, so its permission asks come to the Inbox.').closest('li')!;
      expect(line!.compareDocumentPosition(mode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});
