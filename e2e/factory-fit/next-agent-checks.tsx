/* A sign-off whose button starts the next agent, with two warnings of that
   start under its buttons, as a row and as a card (`layout=cards`), so
   Playwright can measure that the lines wrap inside the pane and the buttons
   keep their one line. The spec sets the desktop's bridge, which holds the
   checks, before the page loads. */
import { FactoryAskCards } from '../../src/renderer/cowork/factory/asks/FactoryAskCards';
import { ask, snapshot, workItem, workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../../src/renderer/cowork/factory/inbox/inboxSnapshot';
import { FactoryProjectSettingsProvider } from '../../src/renderer/cowork/factory/projectSettings/FactoryProjectSettings';

const params = new URLSearchParams(location.search);
const nothing = () => undefined;

if (params.get('part') === 'next-agent-checks') {
  const network = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (pathname.endsWith('/factory/version')) return Response.json({ factory_api_version: '0123456789ab', factory_api_markers: ['sign-off-next-start'] });
    return network(input, init);
  };
}

const SIGN_OFF = ask('sign-off', {
  kind: 'sign_off', source: 'sidecar', session_id: 'plan-1', agent_name: 'Plan', harness: 'claude_code', work_item_id: workItemUuid(1), opened_seq: 1,
  summary: 'Add retry to the sync job, and make the write safe to repeat after a crash.',
  handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false, then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work',
    next_pick: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false } } },
});

export function NextAgentWarnings() {
  return <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
    skillScopeKey="fixture" onOpenConnectors={nothing} onOpenSkills={nothing}>
    <InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { title: 'Add retry to the sync job', work_kind: 'small_fix' })] })}>
      <div style={{ padding: 12 }}>
        <section data-row="sign-off" style={{ minWidth: 0 }}>
          <FactoryAskCards layout={params.get('layout') === 'cards' ? 'cards' : 'rows'} asks={[SIGN_OFF]}
            onAnswer={async () => undefined} onOpenTerminal={nothing} onOpenAgent={nothing} announce={false} />
        </section>
      </div>
    </InboxSnapshotProvider>
  </FactoryProjectSettingsProvider>;
}
