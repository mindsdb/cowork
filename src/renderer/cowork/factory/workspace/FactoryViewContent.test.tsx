import { render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { FactoryViewContent } from './FactoryViewContent';

const agentsView = vi.hoisted(() => vi.fn<(props: { models?: unknown }) => null>(() => null));
vi.mock('../agents/FactoryAgentsView', () => ({ FactoryAgentsView: agentsView }));

it('hands Agents the composer catalog, which names an Anton agent’s model', () => {
  const models = [{ id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
  const props = {
    route: { kind: 'agents' }, context: { viewKey: 'agents', visible: true, active: true, back: vi.fn(), open: vi.fn() },
    inbox: { latest: [], load: {} }, keysActive: true, storeKey: 'one', serverOnline: true, models,
    projectName: () => undefined, onOutcome: vi.fn(),
  } as unknown as ComponentProps<typeof FactoryViewContent>;
  render(<FactoryViewContent {...props} />);
  expect(agentsView.mock.calls[0][0]).toMatchObject({ models });
});
