import { agent } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';

/* Session `numbers.at(-1)`, started from the agent `parent`, as the snapshot lists it. */
export function sessionOf(parent: string, itemId: string, numbers: readonly number[], fields: Partial<InboxAgent> = {}): InboxAgent {
  const number = numbers.at(-1);
  return agent(`s${number}`, itemId, {
    name: `session-3f9a1c2e-${number}`, flow_agent: 'sub_session', group: 'working', state: 'working',
    sub_session: { parent_session_id: parent, root_agent: 'build', numbers: [...numbers], fork_of: null, may_write: true }, ...fields,
  });
}
