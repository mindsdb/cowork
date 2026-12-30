import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchCheckAnswer, BranchRepository, BranchTarget } from '../../../../shared/factory-branch';
import type { WorktreeCall, WorktreePreview } from '../../../../shared/factory-worktree';
import type { HeldBranch, HeldSetup, HostedAgentInfo, LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { FactoryAsk } from '../asks/types';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn<() => Promise<WorktreeCall<WorktreePreview>>>(),
  supportsHostedClaude: () => true,
  preflight: vi.fn(async (): Promise<readonly LaunchCheck[]> => []),
  readMemory: vi.fn(async () => null),
  readPermission: vi.fn(async () => null),
  agents: vi.fn(async (): Promise<HostedAgentInfo[]> => []),
  onOpened: () => () => {},
  checkBranch: vi.fn<(target: BranchTarget) => Promise<BranchCheckAnswer>>(async () => ({ ok: false, error: 'unavailable' })),
  launch: vi.fn<(...args: unknown[]) => Promise<LaunchResult>>(),
  heldSetup: vi.fn<(askId: string) => Promise<HeldSetup | HeldBranch | null>>(async () => null),
}));
const settings = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: host,
}));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({
  useOpenFactoryProjectSettings: () => settings.open,
}));

import { ProposalStart } from './ProposalStart';
import { forgetStartRecords } from './startRecord';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { snapshot, workItem } from '../inbox/inboxFixtures';

const NAME = 'jdoe/wi-12-fix-the-flaky-login-test';
const FREE: BranchRepository = { resource_id: 'res_1', repo: 'alpha-api', state: 'free', git: null };
const TAKEN: BranchRepository = { resource_id: 'res_2', repo: 'alpha-web', state: 'taken', git: `9f1c2ab refs/heads/${NAME}` };
const UNREACHABLE: BranchRepository = { resource_id: 'res_2', repo: 'alpha-web', state: 'unreachable', git: 'fatal: unable to access: Could not resolve host: github.com' };
const MISSING: BranchRepository = { resource_id: 'res_3', repo: 'alpha-docs', state: 'missing', git: 'Repository alpha-docs has no checkout on this computer' };
const TAKEN_SENTENCE = `alpha-web already has a branch that takes the name ${NAME}. Edit the name to turn Start on.`;

function checked(overrides: Partial<Extract<BranchCheckAnswer, { ok: true }>['check']> = {}): BranchCheckAnswer {
  return { ok: true, check: { name: NAME, own: false, refusal: null, startable: true, repositories: [FREE], ...overrides } };
}

function ask(flowAgent: 'build' | 'debug' | 'review' | 'start_work' = 'build', state: FactoryAsk['state'] = 'open'): FactoryAsk {
  return {
    ask_id: 'ask_7', opened_seq: 3, kind: 'next_agent', session_id: null, agent_name: null, project_id: 'project-1',
    work_item_id: '00000012-0000-4000-8000-000000000012', summary: '', questions: [], grant: null, secret: false, state,
    opened_at: '2026-12-05T10:00:00Z', expires_at: null, sent_at: null, refused_at: null, answerable_in: ['inbox'],
    decision: null, repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false,
    proposal: { model: null, effort: null, ultracode: false, flow_agent: flowAgent, harness: 'claude_code', launch_mode: 'own_login',
      start_line: 'Add retry to the sync job.', proposed_by_session_id: null, proposed_by_name: null },
  };
}

function renderAsk(fixture = ask(), onAnswer = vi.fn(async (): Promise<void | LaunchResult> => undefined)) {
  render(<ProposalStart ask={fixture} proposal={fixture.proposal!} startable projectId="project-1" ready onAnswer={onAnswer} />);
  return onAnswer;
}

/* Reads Retry once Git failed. */
const start = () => screen.getByRole('button', { name: /^(Start|Retry)$/ });
/* What a Start click with no warnings carries: the project its checks ran with. */
/* The project and agent the checks ran with; each test's own agent. */
const shown = { checkContext: { projectId: 'project-1', flowAgent: expect.any(String) } };
const nameField = () => screen.getByRole('textbox', { name: 'Branch' });

const NO_HOLDER: WorktreePreview = {
  held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
};

beforeEach(() => {
  forgetStartRecords();
  host.previewWorktree.mockReset().mockResolvedValue({ kind: 'ok', value: NO_HOLDER });
  host.checkBranch.mockReset().mockResolvedValue(checked());
  host.preflight.mockClear();
  host.launch.mockReset();
  host.heldSetup.mockReset().mockResolvedValue(null);
  settings.open.mockReset();
});

/* Fix my PR's Review takes the PR's head branch, which the work item holds
   from its Start, so the line shows it read only. Cowork never switches the
   user's checkout or drops a commit: a branch a folder has checked out, or
   one with commits the PR lacks, keeps Start off until the user changes it. */
describe("the branch line on a Fix my PR Review's card", () => {
  const PR_BRANCH = 'jdoe/fix-login';
  const fixReview = () => {
    const fixture = ask('review');
    return { ...fixture, proposal: { ...fixture.proposal!, work_kind: 'pr_fix' as const } };
  };
  const target = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'review', workKind: 'pr_fix', name: null };

  it("checks the PR's branch and shows it read only, with Start on", async () => {
    host.checkBranch.mockResolvedValue(checked({ name: PR_BRANCH, own: true, repositories: [{ ...FREE, state: 'behind' }] }));
    renderAsk(fixReview());
    expect(await screen.findByDisplayValue(PR_BRANCH)).toHaveAttribute('readonly');
    expect(host.checkBranch).toHaveBeenCalledWith(target);
    await waitFor(() => expect(start()).toBeEnabled());
  });

  it.each([
    ['checked_out', 'Switch alpha-api off jdoe/fix-login first: Fix my PR works on that branch in its own folder.'],
    ['diverged', 'Your jdoe/fix-login has commits the PR doesn’t. Push them or remove them first.'],
  ] as const)('keeps Start off for a PR branch that is %s, with Git’s words', async (state, sentence) => {
    const repository: BranchRepository = { ...FREE, state, git: `'${PR_BRANCH}' is held` };
    host.checkBranch.mockResolvedValue(checked({ name: PR_BRANCH, own: true, startable: false, repositories: [repository] }));
    renderAsk(fixReview());
    const note = await screen.findByText(sentence);
    expect(note.closest('[role="alert"]')).toHaveTextContent(repository.git!);
    expect(start()).toBeDisabled();
  });

  it("names the refused repository when the branch route refuses the PR's branch at Start", async () => {
    const refusal = { error: 'branch_checked_out' as const, repositories: [{ ...FREE, state: 'checked_out' as const, git: null }] };
    /* The user checked the branch out after the card's check; the check after the refusal finds it too. */
    host.checkBranch.mockResolvedValueOnce(checked({ name: PR_BRANCH, own: true, repositories: [{ ...FREE, state: 'own' }] }))
      .mockResolvedValue(checked({ name: PR_BRANCH, own: true, startable: false, repositories: refusal.repositories }));
    const onAnswer = vi.fn(async (): Promise<void | LaunchResult> => ({ ok: false, refusal: { code: 'branch_refused', refusal } }));
    renderAsk(fixReview(), onAnswer);
    await screen.findByDisplayValue(PR_BRANCH);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    expect(await screen.findByText('Switch alpha-api off jdoe/fix-login first: Fix my PR works on that branch in its own folder.')).toBeInTheDocument();
    expect(onAnswer.mock.calls[0]).toContainEqual({ ...target, name: PR_BRANCH });
    await waitFor(() => expect(start()).toBeDisabled());
  });

  it('checks nothing for a Review on any other kind', async () => {
    renderAsk(ask('review'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(screen.queryByRole('textbox', { name: 'Branch' })).toBeNull();
    expect(host.checkBranch).not.toHaveBeenCalled();
  });
});

describe('the branch line on a next-agent ask', () => {
  it.each(['build', 'debug'] as const)('asks for the proposed name for %s and shows it, with Start on', async (flowAgent) => {
    renderAsk(ask(flowAgent));
    expect(await screen.findByText(`${flowAgent === 'build' ? 'Build' : 'Debug'} gets its own branch and its own copy of the code to work in.`)).toBeInTheDocument();
    expect(host.checkBranch).toHaveBeenCalledWith({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent, name: null });
    expect(nameField()).toHaveValue(NAME);
    await waitFor(() => expect(start()).toBeEnabled());
  });

  /* The sentence leaves the name to the field under it, which reads "Branch". */
  it('starts the line with a green check and names the branch only in the field labeled Branch', async () => {
    renderAsk();
    const sentence = await screen.findByText('Build gets its own branch and its own copy of the code to work in.');
    const line = sentence.closest('p')!;
    expect(line).not.toHaveTextContent(NAME);
    const mark = line.querySelector('svg.factory-launch-checks__mark');
    expect(mark).toHaveAttribute('aria-hidden', 'true');
    expect(line.firstElementChild).toBe(mark);
    expect(screen.getByRole('textbox', { name: 'Branch' })).toHaveValue(NAME);
  });

  it('takes the name only from the check, whatever else the proposal carries', async () => {
    const fixture = ask();
    /* The ask arrives as JSON, so a key the proposal doesn't declare can ride along. */
    renderAsk({ ...fixture, proposal: { ...fixture.proposal!, branch: 'jdoe/stale' } as unknown as FactoryAsk['proposal'] });
    expect(await screen.findByDisplayValue(NAME)).toBe(nameField());
    expect(host.checkBranch).toHaveBeenCalledExactlyOnceWith({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: null });
  });

  it('shows no branch line and checks nothing on a later agent\u2019s card, whose Start stays off', async () => {
    const fixture = ask('build');
    render(<ProposalStart ask={fixture} proposal={fixture.proposal!} startable={false} projectId="project-1" ready onAnswer={vi.fn()} />);
    expect(await screen.findByRole('note')).toHaveTextContent('Build');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(screen.queryByRole('textbox', { name: 'Branch' })).toBeNull();
    expect(start()).toBeDisabled();
    expect(host.checkBranch).not.toHaveBeenCalled();
    expect(host.heldSetup).not.toHaveBeenCalled();
  });

  it('shows no branch line and checks nothing for an agent that makes no branch', async () => {
    renderAsk(ask('start_work'));
    await waitFor(() => expect(start()).toBeEnabled());
    expect(screen.queryByRole('textbox', { name: 'Branch' })).toBeNull();
    expect(host.checkBranch).not.toHaveBeenCalled();
  });

  it('keeps Start off for a taken name, naming the repository with Git’s words, until an edit frees it', async () => {
    host.checkBranch.mockImplementation(async ({ name }) => name === null
      ? checked({ startable: false, repositories: [FREE, TAKEN] })
      : checked({ name: name!, repositories: [FREE] }));
    renderAsk();
    const alert = await screen.findByText(TAKEN_SENTENCE);
    expect(alert).toHaveAttribute('role', 'alert');
    expect(nameField()).toHaveAccessibleDescription(TAKEN_SENTENCE);
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(TAKEN.git!)).toBeInTheDocument();
    expect(start()).toBeDisabled();

    fireEvent.change(nameField(), { target: { value: 'jdoe/wi-12-login-flake' } });
    await waitFor(() => expect(host.checkBranch).toHaveBeenLastCalledWith({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-login-flake' }));
    await waitFor(() => expect(start()).toBeEnabled());
    expect(screen.queryByText(/already has a branch/)).toBeNull();
  });

  it('checks an edit once it rests, not on every key', async () => {
    renderAsk();
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(1));
    fireEvent.change(nameField(), { target: { value: 'jdoe/a' } });
    fireEvent.change(nameField(), { target: { value: 'jdoe/ab' } });
    fireEvent.change(nameField(), { target: { value: 'jdoe/abc' } });
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(2));
    expect(host.checkBranch).toHaveBeenLastCalledWith({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/abc' });
  });

  describe('when the work item takes another title', () => {
    const titled = (title: string, onAnswer: () => Promise<void | LaunchResult>) => {
      const fixture = ask();
      return <InboxSnapshotProvider value={snapshot({ work_items: [workItem(12, { title })] })}>
        <ProposalStart ask={fixture} proposal={fixture.proposal!} startable projectId="project-1" ready onAnswer={onAnswer} />
      </InboxSnapshotProvider>;
    };
    const target = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build' };

    it('checks the name again, and a Start meanwhile sends no name from the old title', async () => {
      const onAnswer = vi.fn(async (): Promise<void | LaunchResult> => undefined);
      const view = render(titled('ENG-1234', onAnswer));
      expect(await screen.findByDisplayValue(NAME)).toBeInTheDocument();
      let answer!: (value: BranchCheckAnswer) => void;
      host.checkBranch.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
      view.rerender(titled('Login fails on Safari', onAnswer));
      await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(2));
      expect(host.checkBranch).toHaveBeenLastCalledWith({ ...target, name: null });
      expect(screen.queryByDisplayValue(NAME)).toBeNull();
      await waitFor(() => expect(start()).toBeEnabled());
      fireEvent.click(start());
      await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
      expect(onAnswer.mock.calls[0]).toContainEqual({ ...target, name: null });
      await act(async () => answer(checked({ name: 'jdoe/login-fails-on-safari' })));
      expect(screen.getByDisplayValue('jdoe/login-fails-on-safari')).toBeInTheDocument();
    });

    it('keeps a typed name, and checks nothing again', async () => {
      const onAnswer = vi.fn(async (): Promise<void | LaunchResult> => undefined);
      host.checkBranch.mockImplementation(async ({ name }) => checked(name ? { name } : {}));
      const view = render(titled('ENG-1234', onAnswer));
      await screen.findByDisplayValue(NAME);
      fireEvent.change(nameField(), { target: { value: 'jdoe/mine' } });
      await waitFor(() => expect(host.checkBranch).toHaveBeenLastCalledWith({ ...target, name: 'jdoe/mine' }));
      const asked = host.checkBranch.mock.calls.length;
      view.rerender(titled('Login fails on Safari', onAnswer));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
      expect(host.checkBranch).toHaveBeenCalledTimes(asked);
      expect(nameField()).toHaveValue('jdoe/mine');
      fireEvent.click(start());
      await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
      expect(onAnswer.mock.calls[0]).toContainEqual({ ...target, name: 'jdoe/mine' });
    });
  });

  it('leaves Start on for a remote it couldn’t reach, with Git’s words', async () => {
    host.checkBranch.mockResolvedValue(checked({ repositories: [FREE, UNREACHABLE] }));
    renderAsk();
    const note = await screen.findByText('Cowork couldn’t reach alpha-web’s remote to check the name. Start checks again.');
    expect(note.closest('[role="status"]')).toHaveTextContent(UNREACHABLE.git!);
    await waitFor(() => expect(start()).toBeEnabled());
  });

  it('keeps Start off for a name Git refuses and for an empty name', async () => {
    host.checkBranch.mockResolvedValue({ ok: false, error: 'invalid_branch_name' });
    renderAsk();
    expect(await screen.findByText('Git can’t use this as a branch name. Edit it to turn Start on.')).toBeInTheDocument();
    expect(start()).toBeDisabled();
    host.checkBranch.mockResolvedValue(checked());
    fireEvent.change(nameField(), { target: { value: '   ' } });
    expect(screen.getByText('Git can’t use this as a branch name. Edit it to turn Start on.')).toBeInTheDocument();
    expect(start()).toBeDisabled();
  });

  it('shows the work item’s own branch read only, with Start on', async () => {
    host.checkBranch.mockResolvedValue(checked({ own: true, repositories: [{ ...FREE, state: 'own' }] }));
    renderAsk();
    expect(await screen.findByText('This work item already has its branch, so Build works on it and Cowork makes no new one.')).toBeInTheDocument();
    expect(screen.queryByText(/gets its own branch/)).toBeNull();
    expect(nameField()).toHaveAttribute('readonly');
    await waitFor(() => expect(start()).toBeEnabled());
  });

  it('checks again on focus only once the running check answered', async () => {
    let answer!: (value: BranchCheckAnswer) => void;
    host.checkBranch.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    renderAsk();
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(1));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(host.checkBranch).toHaveBeenCalledTimes(1);
    await act(async () => { answer(checked()); });
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(2));
  });

  it('keeps Start on when the check got no answer, and says Start checks again', async () => {
    host.checkBranch.mockResolvedValue({ ok: false, error: 'unavailable' });
    renderAsk();
    expect(await screen.findByText('Cowork couldn’t check the name. Start checks again.')).toBeInTheDocument();
    await waitFor(() => expect(start()).toBeEnabled());
  });

  it('keeps Start off for a repository that has no checkout here, with Cowork’s words', async () => {
    host.checkBranch.mockResolvedValue(checked({ startable: false, repositories: [FREE, MISSING] }));
    renderAsk();
    const note = await screen.findByText('alpha-docs is no longer in this project, or has no checkout on this computer. Fix it in Project settings to turn Start on.');
    expect(note.closest('[role="alert"]')).toHaveTextContent(MISSING.git!);
    expect(start()).toBeDisabled();
  });

  it('lets an edit that rests while a check runs wait for it, then checks the edit', async () => {
    let answer!: (value: BranchCheckAnswer) => void;
    host.checkBranch.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    renderAsk();
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(1));
    fireEvent.change(nameField(), { target: { value: 'jdoe/abc' } });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
    expect(host.checkBranch).toHaveBeenCalledTimes(1);
    await act(async () => { answer(checked()); });
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(2));
    expect(host.checkBranch).toHaveBeenLastCalledWith({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/abc' });
  });
});

describe('a Project with no repository', () => {
  it('says to add one, keeps Start off, and opens Project settings', async () => {
    host.checkBranch.mockResolvedValue(checked({ name: 'wi-12-fix', refusal: 'no_repository', startable: false, repositories: [] }));
    renderAsk();
    const notice = (await screen.findByText('Add a repository to this project')).closest('[role="alert"]') as HTMLElement;
    expect(notice).toHaveTextContent('Build writes code, and this project has no repository. Start stays off until it has one.');
    expect(start()).toBeDisabled();
    fireEvent.click(within(notice).getByRole('button', { name: 'Project settings' }));
    expect(settings.open).toHaveBeenCalledExactlyOnceWith('project-1');
  });

  it('names folders with no remote apart from no repository, from the check and from a Start', async () => {
    const noRemote = 'Build writes code, and this project’s folders have no remote. Start stays off until the project has a repository with a remote.';
    host.checkBranch.mockResolvedValue(checked({ name: 'wi-12-fix', refusal: 'no_remote_repository', startable: false, repositories: [] }));
    renderAsk();
    const notice = (await screen.findByText('Add a repository to this project')).closest('[role="alert"]') as HTMLElement;
    expect(notice).toHaveTextContent(noRemote);
    expect(start()).toBeDisabled();
    cleanup();
    host.checkBranch.mockResolvedValue(checked());
    renderAsk(ask(), vi.fn(async (): Promise<LaunchResult> => {
      host.checkBranch.mockImplementation(() => new Promise(() => {}));
      return { ok: false, refusal: { code: 'branch_refused', refusal: { error: 'no_remote_repository' } } };
    }));
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    expect(await screen.findByText(noRemote)).toBeInTheDocument();
    await waitFor(() => expect(start()).toBeDisabled());
  });

  it('asks for a repository when the work item names none, from the check and from a Start, and never says the project needs one', async () => {
    const pick = 'Select a repository for this work item first.';
    host.checkBranch.mockResolvedValue(checked({ refusal: 'no_repository_selected', startable: false, repositories: [] }));
    renderAsk();
    expect(await screen.findByText(pick)).toBeInTheDocument();
    expect(screen.queryByText('Add a repository to this project')).toBeNull();
    expect(start()).toBeDisabled();
    cleanup();
    host.checkBranch.mockResolvedValue(checked());
    renderAsk(ask(), vi.fn(async (): Promise<LaunchResult> => {
      host.checkBranch.mockImplementation(() => new Promise(() => {}));
      return { ok: false, refusal: { code: 'branch_refused', refusal: { error: 'no_repository_selected' } } };
    }));
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    expect(await screen.findByText(pick)).toBeInTheDocument();
    expect(screen.queryByText('Add a repository to this project')).toBeNull();
    await waitFor(() => expect(start()).toBeDisabled());
  });

  it.each([
    ['the window gets focus', 'focus'],
    ['a Project changes', 'anton:projects-changed'],
  ])('turns Start back on after a no_repository Start once %s and the check finds a repository', async (_, event) => {
    const none = checked({ refusal: 'no_repository', startable: false, repositories: [] });
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => {
      host.checkBranch.mockResolvedValue(none);
      return { ok: false, refusal: { code: 'branch_refused', refusal: { error: 'no_repository' } } };
    });
    renderAsk(ask(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    expect(await screen.findByText('Add a repository to this project')).toBeInTheDocument();
    await waitFor(() => expect(start()).toBeDisabled());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    host.checkBranch.mockResolvedValue(checked());
    const asked = host.checkBranch.mock.calls.length;
    act(() => { window.dispatchEvent(new Event(event)); });
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(asked + 1));
    await waitFor(() => expect(start()).toBeEnabled());
    expect(screen.queryByText('Add a repository to this project')).toBeNull();
  });

  it('keeps a Start’s refusal over a check that began before it, and checks again after it', async () => {
    let answer!: (value: BranchCheckAnswer) => void;
    const none = checked({ refusal: 'no_repository', startable: false, repositories: [] });
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => ({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'no_repository' } } }));
    renderAsk(ask(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    host.checkBranch.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    act(() => { window.dispatchEvent(new Event('anton:projects-changed')); });
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(2));
    host.checkBranch.mockResolvedValue(none);
    fireEvent.click(start());
    expect(await screen.findByText('Add a repository to this project')).toBeInTheDocument();
    await act(async () => { answer(checked()); });
    expect(screen.getByText('Add a repository to this project')).toBeInTheDocument();
    expect(start()).toBeDisabled();
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(3));
    expect(screen.getByText('Add a repository to this project')).toBeInTheDocument();
  });
});

describe('Start on a Build ask', () => {
  it('sends the name the field shows with the answer, for desktop main to make the branch', async () => {
    const onAnswer = renderAsk();
    await screen.findByDisplayValue(NAME);
    fireEvent.change(nameField(), { target: { value: ' jdoe/wi-12-login-flake ' } });
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    expect(onAnswer).toHaveBeenCalledWith('ask_7', expect.objectContaining({ decision: 'start', opened_seq: 3 }), shown,
      { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-login-flake' });
  });

  it('turns Start off when Start finds the name taken, and checks again', async () => {
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => {
      host.checkBranch.mockResolvedValue(checked({ startable: false, repositories: [FREE, TAKEN] }));
      return { ok: false, refusal: { code: 'branch_refused', refusal: { error: 'branch_taken', repositories: [TAKEN] } } };
    });
    renderAsk(ask(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    const asked = host.checkBranch.mock.calls.length;
    fireEvent.click(start());
    expect(await screen.findByText(TAKEN_SENTENCE)).toBeInTheDocument();
    await waitFor(() => expect(start()).toBeDisabled());
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledTimes(asked + 1));
    expect(start()).toBeDisabled();
  });

  it('shows the branch a refused Start made in some repositories as the work item’s own, read only', async () => {
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => {
      host.checkBranch.mockResolvedValue(checked({ own: true, repositories: [{ ...FREE, state: 'own' }] }));
      return { ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [{ resource_id: 'res_2', repo: 'alpha-web', git: 'fatal: cannot lock ref' }] } } };
    });
    renderAsk(ask(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.change(nameField(), { target: { value: 'jdoe/edited' } });
    host.checkBranch.mockImplementation(async ({ name }) => checked({ name: name ?? NAME }));
    await waitFor(() => expect(host.checkBranch).toHaveBeenLastCalledWith({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/edited' }));
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    expect(await screen.findByText('This work item already has its branch, so Build works on it and Cowork makes no new one.')).toBeInTheDocument();
    expect(nameField()).toHaveValue(NAME);
    expect(nameField()).toHaveAttribute('readonly');
    expect(screen.getByText('fatal: cannot lock ref')).toBeInTheDocument();
  });

  it('shows Git’s words when Start couldn’t make the branch, and leaves Start on to try again', async () => {
    const git = 'fatal: couldn’t find remote ref staging';
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => ({
      ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [{ resource_id: 'res_1', repo: 'alpha-api', git }] } },
    }));
    const first = ask();
    const repositories = ['alpha-api', 'alpha-web'].map((repo, index) => ({ resource_id: `res_${index + 1}`, repo, base_branch: 'main', branch_created_at: null, tier_key: null }));
    renderAsk({ ...first, proposal: { ...first.proposal!, repositories } }, onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    const alert = (await screen.findByText('Cowork couldn’t make the branch in alpha-api')).closest<HTMLElement>('[role="alert"]')!;
    /* A first agent's card holds the repositories in its own row, so it offers no removal here. */
    expect(alert).toHaveTextContent('Build didn’t start. Fix what Git says, then click Retry.');
    expect(within(alert).getByRole('group', { name: 'alpha-api failed' })).toHaveTextContent(git);
    expect(within(alert).queryByRole('button')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled());
  });

  it('says once that a repository can’t be reached, in Git’s words of the failed start', async () => {
    renderAsk(ask(), vi.fn(async (): Promise<LaunchResult> => {
      host.checkBranch.mockResolvedValue(checked({ repositories: [FREE, UNREACHABLE] }));
      return { ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [{ resource_id: 'res_2', repo: 'alpha-web', git: 'fatal: no route' }] } } };
    }));
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await screen.findByText('fatal: no route');
    await waitFor(() => expect(start()).toBeEnabled());
    expect(screen.queryByText(UNREACHABLE.git!)).toBeNull();
  });

  it('names every repository Git failed in, in the work item’s order', async () => {
    renderAsk(ask(), vi.fn(async (): Promise<LaunchResult> => ({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [
      { resource_id: 'res_1', repo: 'alpha-api', git: 'fatal: first' }, { resource_id: 'res_2', repo: 'alpha-web', git: 'fatal: second' },
    ] } } })));
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    expect(await screen.findByText('Cowork couldn’t make the branch in 2 repositories')).toBeInTheDocument();
    expect(screen.getAllByRole('group', { name: / failed$/ }).map(group => group.textContent)).toEqual(['alpha-apiFailedfatal: first', 'alpha-webFailedfatal: second']);
  });

  it('keeps the hand-off and its edits available after Git refuses the first Start', async () => {
    const fixture = ask();
    fixture.handoff = { kind: 'next', flow_agent: 'start_work', report_written: true };
    fixture.proposal = { ...fixture.proposal!, start_line: 'Build the first version' };
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => ({
      ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [{ resource_id: 'res_1', repo: 'alpha-api', git: 'fetch failed' }] } },
    }));
    renderAsk(fixture, onAnswer);
    await screen.findByDisplayValue(NAME);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await screen.findByText('fetch failed');
    fireEvent.change(nameField(), { target: { value: 'me/retry' } });
    fireEvent.change(screen.getByDisplayValue('Build the first version'), { target: { value: 'Build with the new requirements' } });
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(2));
    expect(onAnswer).toHaveBeenLastCalledWith('ask_7', expect.objectContaining({
      start_line: 'Build with the new requirements', opened_seq: 3,
    }), shown, { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'me/retry' });
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('tries the held go again on a second Start after Git failed, with the same name', async () => {
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => ({
      ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [{ resource_id: 'res_1', repo: 'alpha-api', git: 'fatal: unable to access' }] } },
    }));
    host.launch.mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 's1' } as unknown as HostedAgentInfo });
    renderAsk(ask(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await screen.findByText(/Cowork couldn’t make the branch in alpha-api/);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(host.launch).toHaveBeenCalledWith('ask_7', undefined, {
      expectedOpenedSeq: 3, ...shown, branch: { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: NAME },
    });
    expect(onAnswer).toHaveBeenCalledOnce();
    expect(screen.queryByText(/proposal changed/i)).toBeNull();
  });

  it('starts the held go under the edited name after Start found the name taken', async () => {
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => {
      host.checkBranch.mockResolvedValue(checked({ startable: false, repositories: [FREE, TAKEN] }));
      return { ok: false, refusal: { code: 'branch_refused', refusal: { error: 'branch_taken', repositories: [TAKEN] } } };
    });
    host.launch.mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 's1' } as unknown as HostedAgentInfo });
    renderAsk(ask(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await waitFor(() => expect(start()).toBeDisabled());
    host.checkBranch.mockImplementation(async ({ name }) => checked({ name: name ?? NAME }));
    fireEvent.change(nameField(), { target: { value: 'jdoe/wi-12-login-flake' } });
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(host.launch).toHaveBeenCalledWith('ask_7', undefined, expect.objectContaining({
      expectedOpenedSeq: 3, branch: { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-login-flake' },
    }));
  });

  it('drops the last Start’s Git failure when a new Start begins', async () => {
    const onAnswer = vi.fn(async (): Promise<LaunchResult> => ({
      ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [{ resource_id: 'res_1', repo: 'alpha-api', git: 'fatal: unable to access' }] } },
    }));
    host.launch.mockResolvedValue({ ok: false, refusal: { code: 'go_refused', go: 'go_changed' } });
    renderAsk(ask(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await screen.findByText(/Cowork couldn’t make the branch in alpha-api/);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText(/Cowork couldn’t make the branch/)).toBeNull());
  });

  it('keeps the name read only while Start runs', async () => {
    let finish!: (result: LaunchResult) => void;
    const onAnswer = vi.fn(() => new Promise<LaunchResult>(resolve => { finish = resolve; }));
    renderAsk(ask(), onAnswer);
    await waitFor(() => expect(start()).toBeEnabled());
    expect(nameField()).not.toHaveAttribute('readonly');
    fireEvent.click(start());
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    expect(nameField()).toHaveAttribute('readonly');
    await act(async () => { finish({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'unavailable' } } }); });
    expect(nameField()).not.toHaveAttribute('readonly');
  });
});

describe('a Build card after its answer', () => {
  it('checks nothing while the card shows nothing', async () => {
    const { container } = render(<ProposalStart ask={ask('build', 'answered')} proposal={ask().proposal!} startable projectId="project-1" ready onAnswer={vi.fn()} />);
    await waitFor(() => expect(host.heldSetup).toHaveBeenCalledWith('ask_7'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(container).toBeEmptyDOMElement();
    expect(host.checkBranch).not.toHaveBeenCalled();
  });

  it('shows the branch refusal desktop main still holds when the card remounts, and offers Start again', async () => {
    host.heldSetup.mockResolvedValue({ code: 'branch_refused', refusal: { error: 'git_failed', failures: [{ resource_id: 'res_1', repo: 'alpha-api', git: 'fatal: unable to access' }] } });
    host.launch.mockResolvedValue({ ok: true, agent: { workItemId: '00000012-0000-4000-8000-000000000012', sessionId: 's1' } as unknown as HostedAgentInfo });
    const onAnswer = vi.fn();
    render(<ProposalStart ask={ask('build', 'answered')} proposal={ask().proposal!} startable projectId="project-1" ready onAnswer={onAnswer} />);
    expect(await screen.findByText('Cowork couldn’t make the branch in alpha-api')).toBeInTheDocument();
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(host.launch).toHaveBeenCalledWith('ask_7', undefined, expect.objectContaining({ expectedOpenedSeq: 3 }));
    expect(onAnswer).not.toHaveBeenCalled();
  });
});

describe('the folder check on a writer’s next-agent ask', () => {
  const ports = { PORT: 41020, API_PORT: 41021 };
  const busy: WorktreePreview = { ...NO_HOLDER, held_by: 'build-12', holder_session_id: 'build-session', holder_busy: true, ports,
    uncommitted: [{ repo: 'alpha-api', paths: ['src/login.ts', 'src/app.ts'], more: 3 }, { repo: 'alpha-web', paths: ['index.html'], more: 0 }] };

  function reviewAsk() {
    const item = ask('review');
    item.handoff = { kind: 'next', flow_agent: 'build', report_written: true };
    return item;
  }

  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  it('lists the ports and each repository’s uncommitted files, then enables Start when the writer goes idle', async () => {
    host.previewWorktree.mockResolvedValueOnce({ kind: 'ok', value: busy }).mockResolvedValue({ kind: 'ok', value: { ...busy, holder_busy: false } });
    const answer = renderAsk(reviewAsk());
    expect(await screen.findByText(/build-12 is working in this branch/)).toBeVisible();
    expect(start()).toBeDisabled();
    expect(screen.getByText('API_PORT 41021', { selector: 'code' }).closest('p')).toHaveTextContent(/^Ports: PORT 41020 and API_PORT 41021, free for this worktree\.$/);
    expect(screen.getByText('Uncommitted changes in alpha-api: src/login.ts, src/app.ts, and 3 more files')).toBeVisible();
    expect(screen.getByText('Uncommitted changes in alpha-web: index.html')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(await screen.findByText('Start stops build-12 and opens this branch’s folder.')).toBeVisible();
    expect(start()).toBeEnabled();
    fireEvent.click(start());
    await waitFor(() => expect(answer).toHaveBeenCalledWith('ask_7', expect.any(Object), shown, undefined,
      { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'review', expectedHolder: 'build-session' }));
  });

  it('says when an idle holder has a background task that Start stops with it', async () => {
    host.previewWorktree.mockResolvedValue({ kind: 'ok', value: { ...busy, holder_busy: false, holder_background: true } });
    renderAsk(reviewAsk());
    expect(await screen.findByText('build-12 has a background task running in this branch’s folder. Start stops it with build-12.')).toBeVisible();
    await waitFor(() => expect(start()).toBeEnabled());
  });

  it('asks again after 2 s, doubles the wait to 15 s while nothing changes, and starts over when the holder changes', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    host.previewWorktree.mockResolvedValue({ kind: 'ok', value: busy });
    renderAsk(reviewAsk());
    const reads = () => host.previewWorktree.mock.calls.length;
    const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
    await wait(0);
    expect(screen.getByText(/build-12 is working in this branch/)).toBeVisible();
    expect(reads()).toBe(1);
    await wait(2_000);
    expect(reads()).toBe(2);
    await wait(3_999);
    expect(reads()).toBe(2);
    await wait(1);
    expect(reads()).toBe(3);
    await wait(8_000 + 15_000);
    expect(reads()).toBe(5);
    await wait(14_999);
    expect(reads()).toBe(5);
    host.previewWorktree.mockResolvedValue({ kind: 'ok', value: { ...busy, holder_busy: false } });
    await wait(1);
    expect(reads()).toBe(6);
    await wait(2_000);
    expect(reads()).toBe(7);
  });

  it('keeps checking while Cowork cannot answer, with Start off', async () => {
    host.previewWorktree.mockResolvedValue({ kind: 'unreachable' });
    renderAsk(reviewAsk());
    expect(await screen.findByText('Cowork couldn’t check the worktree. Checking again…')).toBeVisible();
    expect(start()).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(host.previewWorktree).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ status: 409, error: 'worktree_held', detail: 'build-12' }, 'build-12 holds this branch’s folder.'],
    [{ status: 422, error: 'no_remote_repository', detail: null }, 'Build, Debug and Review need a repository with a remote. This Project’s folders have none.'],
    [{ status: 422, error: 'checkout_failed', detail: 'fatal: bad object' }, 'Cowork couldn’t check out this branch’s folder. Check the repository, then open the ask again.'],
  ] as const)('shows the refusal %o, keeps Start off, and stops asking', async (refusal, text) => {
    host.previewWorktree.mockResolvedValue({ kind: 'refused', ...refusal });
    renderAsk(reviewAsk());
    expect(await screen.findByText(text)).toBeVisible();
    expect(start()).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.previewWorktree).toHaveBeenCalledOnce();
  });
});
