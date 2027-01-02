/* The Plan ticket choice, its Build hand-off, and the Properties action
   during Build. Click the action to inspect the signed draft and consent. */
import { useState } from 'react';
import { factoryLaunch } from '../../src/renderer/platform/host';
import type { WorkItemEvent } from '../../src/shared/factory-contract';
import { FactoryAskCards } from '../../src/renderer/cowork/factory/asks/FactoryAskCards';
import { agent, ask, snapshot, workItem, workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { buildEntries } from '../../src/renderer/cowork/factory/inbox/inboxModel';
import { InboxSnapshotProvider } from '../../src/renderer/cowork/factory/inbox/inboxSnapshot';
import { ActivityList } from '../../src/renderer/cowork/factory/inbox/WorkItemActivity';
import { WorkItemProperties } from '../../src/renderer/cowork/factory/inbox/WorkItemProperties';
import { WorkItemStageRow } from '../../src/renderer/cowork/factory/inbox/WorkItemStageRow';
import { activityEntries } from '../../src/renderer/cowork/factory/inbox/workItemView';
import { FactoryProjectSettingsProvider } from '../../src/renderer/cowork/factory/projectSettings/FactoryProjectSettings';
import { WorkItemActionsProvider } from '../../src/renderer/cowork/factory/keys/workItemActions';
import '../../src/renderer/cowork/factory/inbox/work-item-page.css';

const params = new URLSearchParams(location.search);
const state = params.get('state');
const id = workItemUuid(1);
const title = 'Fix the flaky login test';
const branch = 'fix/flaky-login-test';
const repository = { resource_id: 'web', repo: 'northwind/web', base_branch: 'main' };
const card = {
  kind: 'ticket', team: 'NW', team_name: 'Northwind', priority: 2, title,
  description: '## Story\nAs a developer on Northwind, I want the login test to pass whenever the login works, so that a red run means a real bug.\n\n'
    + '## Why this matters\nThe test fails about one run in six on CI, so people run CI again and stop reading its failures.',
} as const;

if (params.get('part') === 'optional-ticket') {
  // The same ready branch, local checkout and free worktree as the hand-off tests.
  Object.assign(factoryLaunch, {
    supportsHostedClaude: () => true, heldSetup: async () => null, readMemory: async () => null,
    readPermission: async () => null, preflight: async () => [], projectChecks: async () => [], agents: async () => [],
    checkBranch: async () => ({ ok: true, check: { name: branch, own: false, startable: true, refusal: null,
      repositories: [{ resource_id: repository.resource_id, repo: repository.repo, state: 'free', git: null }] } }),
    previewWorktree: async () => ({ kind: 'ok', value: { held_by: null, holder_session_id: null, holder_busy: false,
      holder_background: false, holder_state_since: null, uncommitted: [], ports: {} } }),
  } satisfies Partial<typeof factoryLaunch>);
  const network = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (pathname.endsWith('/coding/projects/p1')) return Response.json({ id: 'p1', name: 'Northwind', resources: [
      { id: repository.resource_id, name: 'web', kind: 'repository', repository: repository.repo, local_path: '/work/web',
        default_branch: repository.base_branch, commands: [], checkout_strategy: 'worktree' },
    ] });
    if (pathname.endsWith('/linear-ticket') && (init?.method ?? 'GET') === 'GET') {
      const preview = { connection: 'Northwind Linear', revision: 'a'.repeat(64) };
      if (state === 'recovery') {
        return Response.json({ ...preview, existing: { provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' },
          card: { ...card, title: 'Keep the login test stable', description: 'Keep the cookie parser regression test.' } });
      }
      return Response.json({ ...preview, card: { ...card, story_version: 2 } });
    }
    if (pathname.includes('/api/v1/factory/')) return new Response(null, { status: 404 });
    return network(input, init);
  };
}

const nothing = () => undefined;
function at(minute: number) {
  const day = new Date();
  day.setHours(10, minute, 0, 0);
  return day.toISOString();
}

export function OptionalTicket() {
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const choice = state === 'choice';
  const properties = state === 'properties' || state === 'confirm' || state === 'recovery';
  const plan = agent('plan', id, { name: 'Plan', flow_agent: 'start_work', group: choice ? 'needs_you' : 'ended',
    state: choice ? 'needs_you' : 'done', state_since: at(12), launched_at: at(3) });
  const build = agent('build', id, { launched_at: at(14), state_since: at(14) });
  const item = workItem(1, {
    title, work_kind: 'feature', owner_user_id: 'Alex Morgan', findings_page_id: 'findings', priority: card.priority, created_at: at(0), session_ids: properties ? ['plan', 'build'] : ['plan'],
    flow_step: properties ? 'build' : 'start_work', agent_step: properties ? 'code' : 'create_ticket',
    repositories: [{ ...repository, branch_created_at: properties ? at(14) : null, tier_key: null }],
    branch: properties ? branch : null, takes_linear_ticket: choice, signed_story_version: 2,
    ticket_creation_unconfirmed: state === 'recovery',
    sources: state === 'linked' ? [{ provider: 'linear', ref: 'NW-22', url: 'https://linear.app/northwind/issue/NW-22' }] : [],
    start_sign_off: properties ? null : { session_id: 'plan', linear_ticket_due: choice },
    ...(!choice && { no_ticket_at: at(13), no_ticket_by: 'Alex Morgan' }),
  });
  const fields = { session_id: 'plan', agent_name: 'Plan', work_item_id: id, opened_seq: 5, opened_at: at(13), summary: title };
  const open = choice
    ? ask('ticket', { ...fields, kind: 'reaches_people', source: 'mcp', answerable_in: ['inbox'], linear_write: { ...card, story_version: 2 } })
    : ask('next', { ...fields, kind: 'next_agent', source: 'sidecar', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
      summary: 'The signed plan is version 2 of the User story.',
      proposal: { flow_agent: 'build', work_kind: 'feature', repositories: [repository], harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'xhigh',
        suggestion: { by: 'start_work', pick: { harness: 'claude_code', model: 'claude-opus-5-5', effort: 'xhigh', ultracode: false } },
        ultracode: false, start_line: title, proposed_by_session_id: null, proposed_by_name: null } });
  const snapshotValue = snapshot({ work_items: [item], sessions: properties ? [plan, build] : [plan], open_asks: properties ? [] : [open] });
  const entry = buildEntries(snapshotValue)[0];
  const event = { at: at(12), session_id: 'plan', work_item_id: id, harness: 'claude_code', source: 'sidecar' } as const;
  const events: WorkItemEvent[] = [
    { ...event, seq: 1, kind: 'ask.opened', data: { ask_id: 'sign', kind: 'sign_off' } },
    { ...event, seq: 2, kind: 'ask.answered', data: { ask_id: 'sign', decision: 'sign_off' } },
  ];
  const answers = <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
    skillScopeKey="fixture" onOpenConnectors={nothing} onOpenSkills={nothing}>
    <FactoryAskCards layout="rows" asks={[open]} onAnswer={async (askId, body) => {
      window.dispatchEvent(new CustomEvent('factory-fit-answer', { detail: { askId, body } }));
    }}
      onOpenTerminal={nothing} onOpenAgent={nothing} announce={false} />
  </FactoryProjectSettingsProvider>;
  return <InboxSnapshotProvider value={snapshotValue}>
    <WorkItemActionsProvider value={{ close: () => false }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12, maxWidth: properties ? 460 : 800, padding: properties ? 16 : '16px 0' }}>
        <h2 className="text-base text-ink" style={{ marginInline: properties ? 0 : 16 }}>{title}</h2>
        {properties ? <>
          <h3 className="text-sm text-ink">Properties</h3>
          <WorkItemProperties item={item} projectName="Northwind" />
          <h3 className="text-sm text-ink">Activity</h3>
          <ActivityList entries={activityEntries(entry, [], [])} models={undefined} onOpenFinding={nothing} userInitials="AM" />
        </> : <>
          <WorkItemStageRow entry={entry} agent={plan} events={events} answers={answers} cardsSlot={choice ? undefined : strip} chatSlot={choice ? strip : null} live />
          <div ref={setStrip} className="min-w-0 mx-4" style={{ maxWidth: choice ? undefined : 502 }} />
        </>}
      </div>
    </WorkItemActionsProvider>
  </InboxSnapshotProvider>;
}
