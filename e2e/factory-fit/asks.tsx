/* The ask cards and History's rows, with the longest words they hold. */
import { AnswerHistoryList } from '../../src/renderer/cowork/factory/asks/AnswerHistory';
import { FactoryAskCards } from '../../src/renderer/cowork/factory/asks/FactoryAskCards';
import type { FactoryAsk } from '../../src/renderer/cowork/factory/asks/types';
import type { AnswerHistory } from '../../src/renderer/cowork/factory/asks/useAnswerHistory';
import { ask, workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';

const params = new URLSearchParams(location.search);
const answer = async () => undefined;
const nothing = () => undefined;

const COMMAND = 'cd ~/work/cowork && npm run test:fixtures -- --grep "the longest command an agent has asked to run in this pane"';

/* Closed on an earlier day, so each time shows its date, and one today. */
const closed = (id: string, closedAt: string, fields: Partial<FactoryAsk> = {}) => ask(id, {
  state: 'answered', session_id: 'build-1', work_item_id: workItemUuid(1), decision: 'approve',
  opened_at: closedAt, answered_at: closedAt, closed_at: closedAt, ...fields,
});

const history: AnswerHistory = {
  answers: [
    closed('today', new Date().toISOString(), { summary: 'Run npm test?' }),
    closed('september', '2026-09-28T16:36:00Z', { summary: 'Which of the three migration orders should the release take, given that the sidecar restarts between them?' }),
    closed('november', '2026-11-30T22:48:00Z', { summary: COMMAND }),
  ],
  status: 'ready', more: false, loadingMore: false, moreFailed: false, showMore: nothing, retry: nothing,
};

/* `agents=1` names each row's agent, as a work item's History does. */
export function HistoryRows() {
  return <AnswerHistoryList history={history} title="Your answers to Build"
    agentName={params.get('agents') === '1' ? () => 'Debug' : undefined} />;
}

const open = (id: string, minute: number, fields: Partial<FactoryAsk> = {}) => ask(id, {
  session_id: 'review-1', agent_name: 'Review', work_item_id: workItemUuid(1), opened_at: `2026-12-04T11:0${minute}:00Z`,
  opened_seq: minute, summary: COMMAND, grant: {
    type: 'command', command: COMMAND, paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [],
  }, ...fields,
});

/* Three open asks of one Codex agent that asks repeatedly, as its work item's
   page lists them. The row's answer waits on the agent's page, the widest
   state a row shows. */
const repeated = [1, 2, 3].map(minute => open('repeated-' + minute, minute, { repeatedly_asking: true, harness: 'codex_engine', source: 'engine', answerable_in: ['tab'] }));

export function RepeatedCard() {
  return <FactoryAskCards layout="rows" asks={repeated} onAnswer={answer} onOpenTerminal={nothing} onOpenAgent={nothing} announce={false} />;
}

/* An open plan whose approval came from outside the window. */
const refused = open('refused', 1, {
  kind: 'plan_review', agent_name: 'Scope', summary: 'Implementation plan', grant: null, refused_at: '2026-12-04T11:02:00Z',
});

export function RefusedRow() {
  return <FactoryAskCards layout="rows" asks={[refused]} onAnswer={answer} onOpenTerminal={nothing} announce={false} />;
}
