import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import { DeleteTaskWork } from './DeleteTaskWork';

const work = (overrides) => ({ ok: true, work: { uncommitted: [], unheldCommits: [], unheldCommitCount: 0, ...overrides } });

describe("the delete prompt's list of work a task would lose", () => {
  it('says it is checking while main inspects the worktree', () => {
    render(<DeleteTaskWork check={null} />);

    expect(screen.getByText(/Checking the task's worktree/)).toBeTruthy();
  });

  it('names nothing for a task with nothing to lose', () => {
    const { container } = render(<DeleteTaskWork check={work({})} />);

    expect(container.textContent).toBe('');
  });

  it('names each uncommitted change, up to ten, and counts the rest', () => {
    const files = Array.from({ length: 12 }, (_, i) => `src/file-${i + 1}.ts`);
    render(<DeleteTaskWork check={work({ uncommitted: files })} />);

    expect(screen.getByText("Deleting removes 12 uncommitted changes in the task's worktree:")).toBeTruthy();
    expect(screen.getByText('src/file-1.ts')).toBeTruthy();
    expect(screen.getByText('src/file-10.ts')).toBeTruthy();
    expect(screen.queryByText('src/file-11.ts')).toBeNull();
    expect(screen.getByText('and 2 more')).toBeTruthy();
  });

  it('names the commits no other branch holds', () => {
    render(<DeleteTaskWork check={work({ unheldCommits: [{ sha: 'abc1234', subject: 'Add the feature' }], unheldCommitCount: 1 })} />);

    expect(screen.getByText('Deleting removes 1 commit that no other branch holds:')).toBeTruthy();
    expect(screen.getByText('abc1234 Add the feature')).toBeTruthy();
  });

  it("says the check failed instead of reading it as nothing to lose", () => {
    render(<DeleteTaskWork check={{ ok: false, reason: 'fatal: not a git repository' }} />);

    expect(screen.getByText("Cowork couldn't check the task's worktree for unsaved work: fatal: not a git repository")).toBeTruthy();
  });
});
