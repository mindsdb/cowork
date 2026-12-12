import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { agent } from './inboxFixtures';
import { agentTone, WorkItemAgents } from './WorkItemAgents';

describe("the work item page's agents", () => {
  it.each([
    ['needs_you', 'needs_you', 'warning'],
    ['done', 'ended', 'success'],
    ['working', 'working', 'accent'],
    ['starting', 'working', 'accent'],
    ['stopping', 'working', 'accent'],
    ['idle', 'idle', 'muted'],
    ['stopped', 'stopped', 'muted'],
    ['interrupted', 'ended', 'muted'],
    ['failed', 'ended', 'danger'],
  ] as const)('draws the %s state with the %s group in the %s tone', (state, group, tone) => {
    expect(agentTone({ state, group })).toBe(tone);
  });

  it('draws nothing for a work item with no agents', () => {
    const { container } = render(<WorkItemAgents agents={[]} models={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("names the agent's state, or its group when the state is unknown", () => {
    const { getAllByRole } = render(<WorkItemAgents agents={[
      agent('a1', '00000001-0000-4000-8000-000000000001', { state: 'failed', group: 'ended' }),
      agent('a2', '00000001-0000-4000-8000-000000000001', { state: null, group: 'idle' }),
    ]} models={undefined} />);
    expect(getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'BuildClaude Code · Opus 5.5 · HighFailed',
      'BuildClaude Code · Opus 5.5 · HighIdle',
    ]);
  });
});
