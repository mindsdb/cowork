import { expect, it } from 'vitest';
import i18n, { changeLocale } from '../../../lib/i18n';
import type { FactoryAgentHit, FactoryMessageHit, FactoryPageHit, FactorySearchHit, FactoryWorkItemHit } from '../../../../shared/factory-contract';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { agent, ask, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxAgent, InboxSnapshot } from '../inbox/inboxModel';
import { searchGroups } from './searchRows';
import { parseFactorySearchResponse } from './searchResponse';

const item: FactoryWorkItemHit = {
  type: 'work_item', id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', title: 'Restore tests', state: 'in_progress', item_type: 'work_item',
  work_kind: 'pr_review', flow_step: 'start_work', agent_step: null, needs_you: false, running: false,
  created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-06T15:00:00Z', snoozed_until: null,
};
const page: FactoryPageHit = {
  type: 'page', id: 'pg1', title: 'Onboarding', kind: 'source', writer: null, work_item_title: null,
};
const message: FactoryMessageHit = {
  type: 'message', id: 'msg1', title: 'Status', sender_id: 's1', sender_name: 'Build', recipient_name: 'user',
  work_item_title: null, created_at: item.created_at,
};
function rows(hits: FactorySearchHit[], locale = 'en', models?: ModelPickerSource[], inbox: InboxSnapshot | null = null) {
  return searchGroups(hits, i18n.getFixedT(locale, 'factory'), locale, models, inbox).flatMap(group => group.items);
}

it('shares the Inbox standing and first-agent rules for idle and draft work', () => {
  expect(rows([item])[0].subtitle).toMatch(/ · Idle$/);
  expect(rows([{ ...item, state: 'draft' }])[0].subtitle).toBe('PR review · PR review · Draft');
});

it("names a step its skill declares by the skill's label, and any other step by Factory's name", () => {
  const plan: FactoryWorkItemHit = { ...item, work_kind: 'feature', agent_step: 'ux', agent_step_label: 'Design', running: true };
  expect(rows([plan])[0].subtitle).toContain('Design');
  expect(rows([plan])[0].subtitle).not.toContain('ux');
  for (const agent_step_label of [null, undefined]) {
    expect(rows([{ ...plan, agent_step: 'ticket_draft', agent_step_label }])[0].subtitle).toContain('Write the plan');
  }
});

it('names no step the user already answered, where the snapshot lists the work item at that step', () => {
  const plan: FactoryWorkItemHit = { ...item, work_kind: 'feature', flow_step: 'start_work', agent_step: 'ux', agent_step_label: 'Design', running: true };
  const at = (step: string, approved_stops: string[]) => snapshot({
    work_items: [workItem(1, { id: item.id, work_kind: 'feature', flow_step: 'start_work', agent_step: step, session_ids: ['plan'] })],
    sessions: [agent('plan', item.id, { flow_agent: 'start_work', approved_stops, stage_steps: [{ id: 'ux', label: 'Design', kind: 'stop' }] })],
  });
  expect(rows([plan], 'en', undefined, at('ux', []))[0].subtitle).toContain('Design');
  expect(rows([plan], 'en', undefined, at('ux', ['ux']))[0].subtitle).not.toContain('Design');
  expect(rows([plan], 'en', undefined, at('draft', ['ux']))[0].subtitle).toContain('Design');
});

it("reads the stop of the work item's newest Plan, whatever order the snapshot lists its agents in", () => {
  const plan: FactoryWorkItemHit = { ...item, work_kind: 'feature', flow_step: 'start_work', agent_step: 'ux', agent_step_label: 'Design', running: true };
  const planner = (id: string, approved_stops: string[]) =>
    agent(id, item.id, { flow_agent: 'start_work', approved_stops, stage_steps: [{ id: 'ux', label: 'Design', kind: 'stop' }] });
  const work_items = [workItem(1, { id: item.id, work_kind: 'feature', flow_step: 'start_work', agent_step: 'ux', session_ids: ['z-first', 'a-second'] })];
  expect(rows([plan], 'en', undefined, snapshot({ work_items, sessions: [planner('a-second', []), planner('z-first', ['ux'])] }))[0].subtitle).toContain('Design');
  expect(rows([plan], 'en', undefined, snapshot({ work_items, sessions: [planner('a-second', ['ux']), planner('z-first', [])] }))[0].subtitle)
    .not.toContain('Design');
});

it.each(['done', 'combined', 'dropped'] as const)('shows %s without treating the last edit as a closure date', state => {
  const before = rows([{ ...item, state }])[0].subtitle;
  expect(before).toBe('PR review · ' + i18n.t('state.' + state, { ns: 'factoryInbox' }));
  expect(rows([{ ...item, state, updated_at: '2026-12-07T18:30:00Z' }])[0].subtitle).toBe(before);
});

it('names a Library writer by its kind, and one whose kind is unknown by its session name', () => {
  const finding: FactoryPageHit = { ...page, kind: 'findings', writer: 'build', work_item_title: item.title };
  expect(rows([
    { ...finding, writer_name: 'build-8cb51212' }, { ...finding, id: 'pg2', writer: null, writer_name: 'newer-8cb51212' },
    { ...page, writer_is_user: true }, { ...page, kind: 'image', title: 'login.png' },
  ]).map(row => row.subtitle)).toEqual([
    'Finding · Build · Restore tests', 'Finding · newer-8cb51212 · Restore tests', 'Source · You', 'Image',
  ]);
});

it('names agents, writers and message senders by kind, and tells two Builds on one work item apart', () => {
  const inbox = snapshot({ work_items: [workItem(1, { title: item.title })], sessions: [
    agent('b1', workItemUuid(1), { name: 'build-8cb51212' }), agent('b2', workItemUuid(1), { name: 'build-8cb51212-b' }),
    agent('r1', workItemUuid(1), { name: 'review-8cb51212', flow_agent: 'review' }),
  ] });
  const hit: FactoryAgentHit = { type: 'agent', id: 'b1', title: 'build-8cb51212', work_item_title: item.title, harness: 'claude_code',
    model: null, effort: null, state: 'idle', group: 'idle' };
  const titles = (hits: FactorySearchHit[]) => rows(hits, 'en', undefined, inbox).map(row => row.title);
  expect(titles([hit])).toEqual(['Build']);
  expect(titles([hit, { ...hit, id: 'b2', title: 'build-8cb51212-b' }])).toEqual(['Build', 'Build 2']);
  expect(titles([{ ...hit, id: 'gone', title: 'newer-8cb51212' }])).toEqual(['newer-8cb51212']);
  expect(titles([{ ...message, sender_id: 'b1', sender_name: 'build-8cb51212', recipient_name: 'review-8cb51212' }]))
    .toEqual(['Build to Review: Status']);
});

it('names a session Cowork does not host by its own name, even when the user or an agent has that name too', () => {
  const inbox = snapshot({ work_items: [workItem(1, { title: item.title })], sessions: [
    agent('r1', workItemUuid(1), { name: 'review-8cb51212', flow_agent: 'review' }),
  ] });
  const titles = (sent: object[]) => rows(parseFactorySearchResponse({ results: sent.map(fields => ({ ...message, ...fields })) }).results,
    'en', undefined, inbox).map(row => row.title);
  const outside = { recipient_fallback: 'claude_session' };
  expect(titles([outside, { ...outside, title: 'Ready?' }, { ...outside, recipient_name: 'review-8cb51212' }]))
    .toEqual(['Build to user: Status', 'Build asked user: Ready?', 'Build to review-8cb51212: Status']);
  expect(titles([{ recipient_fallback: null }, { recipient_fallback: null, recipient_name: 'review-8cb51212' }]))
    .toEqual(['Build to you: Status', 'Build to Review: Status']);
});

it('leaves two projects’ coordinators to their project on the second line', () => {
  const coordinator = (id: string, project: string, launched: string) => agent(id, null, { project_id: project, name: 'coord-' + project, flow_agent: 'coordinator', launched_at: launched });
  const inbox = snapshot({ sessions: [coordinator('c1', 'docs', '2026-12-16T09:00:00Z'), coordinator('c2', 'docs', '2026-12-16T10:00:00Z'),
    coordinator('c3', 'auth', '2026-12-16T11:00:00Z')] });
  const hit = (id: string, project: string): FactoryAgentHit => ({ type: 'agent', id, title: 'coord-' + project, work_item_title: null, harness: 'claude_code',
    model: null, effort: null, state: 'idle', group: 'idle', project_id: project, project_name: project });
  expect(rows([hit('c2', 'docs'), hit('c3', 'auth')], 'en', undefined, inbox).map(row => row.title)).toEqual(['Coordinator', 'Coordinator']);
  expect(rows([hit('c1', 'docs'), hit('c2', 'docs')], 'en', undefined, inbox).map(row => row.title)).toEqual(['Coordinator', 'Coordinator 2']);
});

it('adds project labels only to otherwise indistinguishable results, including projects with a shared name', () => {
  const docs = { ...page, project_id: 'p1', project_name: 'Docs' };
  const infra = { ...page, id: 'pg2', project_id: 'p2', project_name: 'Infra' };
  const sameName = { ...page, id: 'pg3', project_id: 'p3', project_name: 'Docs' };
  const unique = { ...docs, id: 'pg4', title: 'Getting started' };
  expect(rows([docs, infra, sameName, unique]).map(row => row.subtitle)).toEqual([
    'Source · Docs · p1', 'Source · Infra', 'Source · Docs · p3', 'Source',
  ]);
});

it('adds the parent folder only to images that share a name within a project, preserving rank and destination', () => {
  const image = { ...page, title: 'login.png', kind: 'image', project_id: 'p1', project_name: 'Docs' };
  const hits = [
    { ...image, id: 'pg2', path: 'web/screens/login.png' },
    { ...image, id: 'pg3', path: 'mobile/screens/login.png' },
    { ...image, id: 'pg4', path: 'login.png' },
  ];
  const read = (results: FactoryPageHit[]) => rows(parseFactorySearchResponse({ results }).results);
  expect(read(hits).map(row => [row.id, row.subtitle])).toEqual([
    ['pg2', 'Image · web/screens'], ['pg3', 'Image · mobile/screens'], ['pg4', 'Image · ./'],
  ]);
  const other = { ...image, id: 'pg5', path: 'web/screens/login.png', project_id: 'p2', project_name: 'Infra' };
  const unique = { ...image, id: 'pg6', title: 'logout.png', path: 'web/screens/logout.png' };
  expect(read([...hits, other, unique]).map(row => row.subtitle)).toEqual([
    'Image · Docs · web/screens', 'Image · Docs · mobile/screens', 'Image · Docs · ./', 'Image · Infra', 'Image',
  ]);
  expect(read([image, { ...image, id: 'pg7' }]).map(row => row.subtitle)).toEqual(['Image · pg1', 'Image · pg7']);
});

it('uses a project ID for colliding labels when the project was removed', () => {
  const hits = [
    page, { ...page, id: 'legacy' },
    { ...page, id: 'pg2', project_id: 'removed-1', project_name: null },
    { ...page, id: 'pg3', project_id: 'removed-2', project_name: null },
  ];
  expect(rows(hits).map(row => row.subtitle)).toEqual([
    'Source · pg1', 'Source · legacy', 'Source · removed-1', 'Source · removed-2',
  ]);
});

it('uses complete Spanish sentences when the recipient is the user', async () => {
  try {
    expect(await changeLocale('es')).toBe('es');
    const hits = [message, { ...message, id: 'msg2', title: '¿Listo?' }];
    expect(rows(hits, 'es').map(row => row.title)).toEqual(['De Build para ti: Status', 'Build te preguntó: ¿Listo?']);
  } finally {
    await changeLocale('en');
  }
});

it('dates a to-do and a message as every Factory date reads, with the full date and time for the row\'s hover', () => {
  /* A Friday evening, three days after both were made. */
  const now = Date.parse('2026-12-04T22:41:00Z');
  const todo: FactoryWorkItemHit = { ...item, item_type: 'todo', state: 'draft' };
  const reminded: FactoryWorkItemHit = { ...todo, id: 'reminded', title: 'Later', snoozed_until: '2026-12-10T00:00:00Z' };
  const [todoRow, remindedRow, messageRow] = searchGroups([todo, reminded, message], i18n.getFixedT('en', 'factory'), 'en', undefined, null, now)
    .flatMap(group => group.items);
  const full = /^Tuesday, December 1, 2026(?:,| at) 12:00\sPM$/;
  expect(todoRow.subtitle).toBe('To-do · added Tue, Dec 1');
  expect(todoRow.dateHover).toMatch(full);
  expect(messageRow.subtitle).toBe('Message · Tue, Dec 1');
  expect(messageRow.dateHover).toMatch(full);
  /* A reminded to-do's subtitle names no day, so its row has no hover. */
  expect(remindedRow.subtitle).toBe('To-do · Reminded later');
  expect(remindedRow.dateHover).toBeUndefined();
});

it('reads a work item hit, which carries no number, and drops the number an older sidecar sends', () => {
  const read = [{ ...item, agent_step_label: null, project_id: null, project_name: null }];
  expect(parseFactorySearchResponse({ results: [item] }).results).toEqual(read);
  expect(parseFactorySearchResponse({ results: [{ ...item, number: 1 }] }).results).toEqual(read);
});

it('decodes older responses without project or writer details', () => {
  const legacy = { ...page, writer: 'build' as const, writer_name: ' ', project_name: '' };
  expect(rows(parseFactorySearchResponse({ results: [legacy] }).results)[0].subtitle).toBe('Source · Build');
  expect(parseFactorySearchResponse({ results: [page] }).results).toEqual([
    { ...page, project_name: null, project_id: null, writer_name: null, writer_is_user: false },
  ]);
});

it('names an Anton agent as its Agents row does, by the composer catalog and with no effort', () => {
  const agent: FactoryAgentHit = {
    type: 'agent', id: 'conv-1', title: 'answer-2', work_item_title: item.title, harness: 'anton',
    model: 'gpt-sol-6-1', effort: 'high', state: 'idle', group: 'idle',
  };
  const models = [{ id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
  expect(rows([agent], 'en', models)[0].subtitle).toBe('On Restore tests · Anton · GPT-6.1 Sol');
  expect(rows([{ ...agent, model: null }], 'en', models)[0].subtitle).toBe('On Restore tests · Anton');
  expect(rows([{ ...agent, harness: 'claude_code', model: 'claude-opus-5-5' }], 'en', models)[0].subtitle)
    .toBe('On Restore tests · Claude · Opus 5.5 · High');
});

it('names the sign-in an agent runs on, as its own info line does, from the hit’s launch mode', () => {
  const agent: FactoryAgentHit = {
    type: 'agent', id: 'b1', title: 'build-8cb51212', work_item_title: item.title, harness: 'claude_code',
    model: 'claude-opus-5-5', effort: 'xhigh', state: 'idle', group: 'idle', launch_mode: 'own_login',
  };
  const models = [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }];
  expect(rows([agent], 'en', models)[0].subtitle).toBe('On Restore tests · Claude · your sign-in · Opus 5.5 · Xhigh');
  expect(rows([{ ...agent, launch_mode: 'mindshub' }], 'en', models)[0].subtitle).toBe('On Restore tests · Claude · MindsHub · Opus 5.5 · Xhigh');
  expect(rows([{ ...agent, launch_mode: null }], 'en', models)[0].subtitle).toBe('On Restore tests · Claude · Opus 5.5 · Xhigh');
});

it('highlights an agent by the state its row reads, not by the group the sidecar files it in', () => {
  const id = workItemUuid(1);
  const inbox = snapshot({ work_items: [workItem(1, { flow_step: 'build' })],
    sessions: [agent('b1', id, { group: 'idle', state: 'idle' })],
    open_asks: [ask('so', { kind: 'sign_off', session_id: 'b1', work_item_id: id })] });
  const hit: FactoryAgentHit = { type: 'agent', id: 'b1', title: 'build-8cb51212', work_item_title: item.title, harness: 'claude_code',
    model: null, effort: null, state: 'idle', group: 'idle' };
  expect(rows([hit], 'en', undefined, inbox)[0]).toMatchObject({ statusLabel: 'Needs you', needsAttention: true });
});

it('reads a listed agent by its chip, and one the snapshot leaves out as Stopped', () => {
  const id = workItemUuid(1);
  const hit: FactoryAgentHit = { type: 'agent', id: 'b1', title: 'build-8cb51212', work_item_title: item.title, harness: 'claude_code',
    model: null, effort: null, state: 'stopped', group: 'stopped' };
  const label = (fields: Partial<InboxAgent>) => rows([hit], 'en', undefined,
    snapshot({ work_items: [workItem(1, { flow_step: 'build' })], sessions: [agent('b1', id, fields)] }))[0].statusLabel;
  expect(label({ group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' })).toBe('Paused');
  expect(label({ group: 'stopped', state: 'stopped', line_code: 'stopped_no_note' })).toBe('Stopped');
  expect(label({ group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' })).toBe('Pausing');
  expect(rows([hit])[0].statusLabel).toBe('Stopped');
});
