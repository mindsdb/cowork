import { render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { buildEntries } from '../inbox/inboxModel';
import { snapshot, workItem } from '../inbox/inboxFixtures';
import { useInboxEntries } from '../inbox/inboxSnapshot';
import { FactoryViewContent } from './FactoryViewContent';

const agentsView = vi.hoisted(() => vi.fn<(props: { models?: unknown }) => null>(() => null));
vi.mock('../agents/FactoryAgentsView', () => ({ FactoryAgentsView: agentsView }));
/* The Library list, which reads the Inbox's entries for its group bars' dots. */
const libraryEntries = vi.hoisted(() => vi.fn<(entries: unknown) => void>());
vi.mock('../library/FactoryLibrary', () => ({
  FactoryLibraryWindow: () => {
    libraryEntries(useInboxEntries());
    return null;
  },
}));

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

it("hands the Library list the entries the Inbox already built, which its group bars' dots read", () => {
  const latest = buildEntries(snapshot({ work_items: [workItem(1, { state: 'done' })] }));
  const props = {
    route: { kind: 'library' }, context: { viewKey: 'library', visible: true, active: true, back: vi.fn(), open: vi.fn() },
    inbox: { latest, load: { snapshot: null } }, keysActive: true, storeKey: 'one', serverOnline: true,
    projectName: () => undefined, onOutcome: vi.fn(),
  } as unknown as ComponentProps<typeof FactoryViewContent>;
  render(<FactoryViewContent {...props} />);
  expect(libraryEntries).toHaveBeenLastCalledWith(latest);
});
