import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { resourceBranches } = vi.hoisted(() => ({ resourceBranches: vi.fn() }));
vi.mock('./api', () => ({ codingApi: { resourceBranches } }));

import { BaseBranchSelect } from './BaseBranchSelect';
import { baseBranchPicker, pickBaseBranch } from './baseBranchTestSupport';
import type { ProjectBranch, RepositoryResource } from './resourceModels';

const BRANCHES: ProjectBranch[] = [
  { name: 'chore/staging-sync', local: false, remote: 'origin' },
  { name: 'feat/local', local: true, remote: null },
  { name: 'main', local: true, remote: 'origin' },
  { name: 'staging', local: true, remote: 'origin' },
];

const row: RepositoryResource = {
  kind: 'repository', id: 'api-1', name: 'api', source_url: 'https://github.com/acme/api.git', local_path: '/work/api',
  computer_id: null, default_branch: 'main', checkout_strategy: 'worktree', commands: [],
};

const onChange = vi.fn();

function Harness({ branch = 'main', required = true }: { branch?: string | null; required?: boolean }) {
  const [resource, setResource] = useState({ ...row, default_branch: branch });
  return (
    <BaseBranchSelect
      resource={resource}
      required={required}
      placeholder={required ? 'Branch, such as main' : 'Repository default'}
      disabled={false}
      onChange={(next, remote) => {
        onChange(next, remote);
        setResource((current) => ({ ...current, default_branch: next }));
      }}
    />
  );
}

const optionNames = () => screen.getAllByRole('option').map((option) => option.textContent);

beforeEach(() => {
  onChange.mockReset();
  resourceBranches.mockReset().mockResolvedValue({ items: BRANCHES });
});

describe('BaseBranchSelect', () => {
  it('lists the branches of the row it is given, and narrows them as you type', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(resourceBranches).not.toHaveBeenCalled();
    await user.click(baseBranchPicker(document.body));
    await waitFor(() => expect(optionNames()).toEqual(['chore/staging-syncon origin', 'feat/local', 'main', 'staging']));
    expect(resourceBranches).toHaveBeenCalledExactlyOnceWith({ ...row });
    await user.keyboard('stag');
    expect(optionNames()).toEqual(['chore/staging-syncon origin', 'staging', 'Use ‘stag’']);
    await user.click(screen.getByRole('option', { name: 'staging' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('staging', 'origin');
    expect(baseBranchPicker(document.body)).toHaveTextContent('staging');
  });

  it.each([
    ['release/2027-01', 'release/2027-01'],
    [' origin/release ', 'release'],
  ])('takes %j, which no list has, as %j', async (typed, saved) => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(baseBranchPicker(document.body));
    await user.keyboard(typed);
    await user.click(await screen.findByRole('option', { name: `Use ‘${saved}’` }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(saved, null);
  });

  it('finds a branch typed with its remote', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(baseBranchPicker(document.body));
    await screen.findByRole('option', { name: 'staging' });
    await user.keyboard('origin/staging');
    expect(optionNames()).toEqual(['staging', 'chore/staging-syncon origin']);
  });

  it('takes the branch typed in full on Enter, not one that only contains it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(baseBranchPicker(document.body));
    await screen.findByRole('option', { name: 'staging' });
    await user.keyboard('staging{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('staging', 'origin');
  });

  it('offers no row for a name Git refuses, and says what a name looks like', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(baseBranchPicker(document.body));
    await user.keyboard('two words');
    expect(screen.queryByRole('option')).toBeNull();
    expect(screen.getByText('Use a Git branch name such as feat/repo-status.')).toBeVisible();
  });

  it('says why a load failed in the open list, still takes a typed name, and loads again on the next open', async () => {
    const user = userEvent.setup();
    resourceBranches.mockRejectedValueOnce(new Error('Could not resolve host: github.com'));
    render(<Harness />);
    await user.click(baseBranchPicker(document.body));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load branches: Could not resolve host: github.com');
    expect(optionNames()).toEqual(['main']);
    await user.keyboard('staging');
    await user.click(screen.getByRole('option', { name: 'Use ‘staging’' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('staging', null);

    await user.click(baseBranchPicker(document.body));
    expect(await screen.findByRole('option', { name: 'chore/staging-sync on origin' })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the saved branch while the list loads, and an older answer never replaces a newer one', async () => {
    const user = userEvent.setup();
    const answers: Array<(page: { items: ProjectBranch[] }) => void> = [];
    resourceBranches.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    render(<Harness />);
    await user.click(baseBranchPicker(document.body));
    expect(await screen.findByText('Loading branches…')).toBeVisible();
    expect(optionNames()).toEqual(['main']);
    // Picking the saved branch again leaves the row, and the remote it holds, alone.
    await user.click(screen.getByRole('option', { name: 'main' }));
    expect(onChange).not.toHaveBeenCalled();

    await user.click(baseBranchPicker(document.body));
    expect(answers).toHaveLength(2);
    answers[1]({ items: BRANCHES });
    await screen.findByRole('option', { name: 'staging' });
    answers[0]({ items: [] });
    await waitFor(() => expect(screen.queryByText('Loading branches…')).toBeNull());
    expect(optionNames()).toHaveLength(4);
  });

  it('goes back to the repository default only where a branch is optional', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness required={false} />);
    await user.click(baseBranchPicker(document.body));
    await user.click(await screen.findByRole('option', { name: 'Repository default' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(null, null);
    expect(baseBranchPicker(document.body)).toHaveTextContent('Repository default');
    unmount();

    render(<Harness branch={null} />);
    await user.click(baseBranchPicker(document.body));
    await screen.findByRole('option', { name: 'main' });
    expect(optionNames()).toHaveLength(4);
    expect(baseBranchPicker(document.body)).toHaveTextContent('Branch, such as main');
    await user.keyboard('{Escape}');
    await pickBaseBranch(user, document.body, 'main');
    expect(onChange).toHaveBeenLastCalledWith('main', 'origin');
  });
});
