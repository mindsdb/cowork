import { describe, expect, expectTypeOf, it } from 'vitest';
import { publishedBody, readDraftPr } from '../../../../shared/factory-contract';
import { MalformedBody } from '../health/parseHelpers';
import {
  agentProposal, antonApprovalGap, coordinatorRoute, isAntonAsk, isDraftPrAsk, isWorkItemCard, optionValue, parseAntonWriteApproval, parseAskProposal,
  parseAutoAnswer, parseDraftPr, parsePlanPicks, parseReportWritten,
  REPLACE_REASONS, RULE_SCOPES, type AskProposal, type AskQuestion, type AutoAnswer, type FactoryAsk, type PlanPicks, type QuotedRuleItem, type RepositoryFactItem, type RuleItem,
} from './types';
import { ask, DRAFT_PR, draftPrAsk } from '../inbox/inboxFixtures';
import { parseInboxSnapshot } from '../inbox/inboxModel';

/* A copy of a coordinator's proposal as cowork-server's Proposal model
   dumps it into the snapshot, with the fields the card doesn't read. The
   paired test in src/shared/factory-contract.test.ts parses dumps that the
   server's own model makes. */
const stored = {
  flow_agent: 'start_work', work_item_id: '00000013-0000-4000-8000-000000000013', work_kind: 'small_fix',
  start_line: 'Fix the flaky login test.', harness: 'claude_code', launch_mode: 'own_login', model: 'opus', effort: 'high',
  ultracode: false, repositories: [], branch: null, working_folder: '', recommendation: null, checks: [],
  recommended_harness: null, recommended_model: null, recommended_effort: null, recommended_ultracode: null,
  recommended_mode: null, parts_requested: null, part_label: null, proposed_by_session_id: 'coord-1',
  proposed_by_name: 'coord-alpha',
};

describe("a next-agent ask's proposal", () => {
  it('reads the fields the card shows, and no proposal as none', () => {
    expect(parseAskProposal(stored)).toEqual({
      flow_agent: 'start_work', work_kind: 'small_fix', harness: 'claude_code', launch_mode: 'own_login', model: 'opus', effort: 'high', ultracode: false,
      start_line: 'Fix the flaky login test.', repositories: [], proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha',
    } satisfies AskProposal);
    expect(parseAskProposal({ ...stored, model: null, effort: null, launch_mode: null, proposed_by_session_id: null, proposed_by_name: null }))
      .toMatchObject({ model: null, effort: null, launch_mode: null, proposed_by_session_id: null, proposed_by_name: null });
    expect(parseAskProposal({ ...stored, part_label: 'a' })?.part_label).toBe('a');
    expect(() => parseAskProposal({ ...stored, part_label: 7 })).toThrow(MalformedBody);
    /* A hand-off's or a first agent's opening words on each harness its card can pick. */
    const heads = { claude_code: 'Answer, with skills.', codex_engine: 'Answer, with skills.', codex_tab: 'Answer.' };
    expect(parseAskProposal({ ...stored, start_line_heads: heads })?.start_line_heads).toEqual(heads);
    expect(parseAskProposal({ ...stored, start_line_heads: null })).not.toHaveProperty('start_line_heads');
    expect(parseAskProposal(null)).toBeNull();
    expect(parseAskProposal(undefined)).toBeNull();
  });

  it('reads which picks the user made in the Start box, and none from a proposal without them', () => {
    const own = { harness: true, model: false, effort: true };
    expect(parseAskProposal({ ...stored, own_picks: own })?.own_picks).toEqual(own);
    expect(parseAskProposal({ ...stored, own_picks: null })).not.toHaveProperty('own_picks');
    expect(parseAskProposal(stored)).not.toHaveProperty('own_picks');
    for (const own_picks of [{ ...own, model: 'yes' }, { harness: true }, 'harness']) {
      expect(() => parseAskProposal({ ...stored, own_picks })).toThrow(MalformedBody);
    }
  });

  /* A hand-off's proposal with the setting on names the agent that
     suggested its picks, and holds the picks in its recommended_* fields. */
  it('reads who suggested the picks and the picks, and no suggestion without suggested_by', () => {
    const suggested = { ...stored, proposed_by_session_id: null, proposed_by_name: null, suggested_by: 'start_work',
      recommended_harness: 'claude_code', recommended_model: 'claude-opus-5-5', recommended_effort: 'high', recommended_ultracode: false };
    expect(parseAskProposal(suggested)?.suggestion).toEqual({
      by: 'start_work', pick: { harness: 'claude_code', model: 'claude-opus-5-5', effort: 'high', ultracode: false },
    });
    expect(parseAskProposal({ ...suggested, recommended_model: null, recommended_effort: null, recommended_ultracode: null })?.suggestion)
      .toEqual({ by: 'start_work', pick: { harness: 'claude_code', model: null, effort: null, ultracode: null } });
    expect(parseAskProposal({ ...suggested, suggested_by: null })).not.toHaveProperty('suggestion');
    expect(parseAskProposal({ ...suggested, suggested_by: undefined })).not.toHaveProperty('suggestion');
    expect(parseAskProposal(stored)).not.toHaveProperty('suggestion');
    for (const fields of [{ suggested_by: 'planner' }, { recommended_harness: 'cursor' }, { recommended_effort: 7 }, { recommended_ultracode: 'yes' }]) {
      expect(() => parseAskProposal({ ...suggested, ...fields })).toThrow(MalformedBody);
    }
  });

  it("reads why a coordinator's Replace is offered, and a reason this build doesn't know as none", () => {
    for (const reason of REPLACE_REASONS) expect(parseAskProposal({ ...stored, replace_reason: reason })?.replace_reason).toBe(reason);
    for (const unread of [undefined, null, 'four_hours', 'a_newer_reason', 7]) {
      expect(parseAskProposal({ ...stored, replace_reason: unread })).not.toHaveProperty('replace_reason');
    }
  });

  it('keeps the base branch each selected repository names, which the go makes its worktree at', () => {
    const repositories = [
      { resource_id: 'res_web', repo: 'acme/web', base_branch: 'release/2.1', branch_created_at: null },
      { resource_id: 'res_api' },
    ];
    expect(parseAskProposal({ ...stored, repositories })?.repositories).toEqual([
      { resource_id: 'res_web', base_branch: 'release/2.1' }, { resource_id: 'res_api', base_branch: null },
    ]);
  });

  /* Start sends the start line as the user's own prompt, and the card names
     the coordinator from proposed_by_session_id, so neither may go missing. */
  it.each([
    ['no start line', { start_line: undefined }],
    ['a start line that is no text', { start_line: 7 }],
    ['no proposer field', { proposed_by_session_id: undefined }],
    ['a proposer that is no text', { proposed_by_session_id: 7 }],
    ["no proposer's name field", { proposed_by_name: undefined }],
    ["a proposer's name that is no text", { proposed_by_name: 7 }],
    ['an agent the contract never names', { flow_agent: 'planner' }],
    ['a harness the contract never names', { harness: 'cursor' }],
    ['a launch mode the contract never names', { launch_mode: 'remote' }],
    ['an effort Claude Code never takes', { effort: 'ultra' }],
    ['an effort Codex never takes', { harness: 'codex_tab', effort: 'extreme' }],
    ["an effort outside a Codex tab's set that an engine model takes", { harness: 'codex_tab', effort: 'none' }],
    ['an engine effort that is no level name', { harness: 'codex_engine', effort: 'High!' }],
    ['an engine effort that is no text', { harness: 'codex_engine', effort: 7 }],
    ['an invalid Anton effort', { harness: 'anton', effort: 'High!' }],
    ['a model that is no text', { model: 7 }],
    ['an Ultracode that is no switch', { ultracode: 'yes' }],
    ['repositories that are no list', { repositories: 'repo-1' }],
    ['a repository with no resource id', { repositories: [{ repo: 'mindsdb/cowork' }] }],
    ['a base branch that is no text', { repositories: [{ resource_id: 'res_web', base_branch: 7 }] }],
    ['opening words that are no map', { start_line_heads: ['Answer.'] }],
    ['opening words for a harness the card never picks', { start_line_heads: { unknown: 'Answer.' } }],
    ['opening words that are no text', { start_line_heads: { codex_tab: 7 } }],
    ['empty opening words', { start_line_heads: { codex_tab: '' } }],
  ])('refuses a proposal with %s', (_label, fields) => {
    expect(() => parseAskProposal({ ...stored, ...fields })).toThrow(MalformedBody);
  });

  /* An effort is checked against its own harness's levels, so a Codex
     proposal's ultra reads, and one proposal never fails the whole read. A
     Codex engine proposal takes any level its model advertises, such as
     none. */
  it.each([
    ['codex_tab', 'ultra'], ['codex_engine', 'ultra'], ['codex_engine', 'none'], ['codex_tab', 'low'], ['anton', null], ['anton', 'medium'],
  ] as const)('reads a %s proposal with the effort %s', (harness, effort) => {
    expect(parseAskProposal({ ...stored, harness, effort })).toMatchObject({ harness, effort });
  });

  it.each([['a list', ['start_work']], ['a string', 'start_work'], ['a number', 7]])('refuses a proposal that is %s', (_label, value) => {
    expect(() => parseAskProposal(value)).toThrow(MalformedBody);
  });

  it.each([
    ['start_work', true], ['pr_review', true], ['build', false], ['review', false], ['debug', false], ['answer', false],
  ] as const)("lets a %s proposal's Start launch: %s", (flowAgent, startable) => {
    const ask = { kind: 'next_agent', proposal: parseAskProposal({ ...stored, flow_agent: flowAgent }) } as FactoryAsk;
    expect(agentProposal(ask)?.startable).toBe(startable);
  });

  /* Review is the first agent of Fix my PR alone: on every other kind it
     comes after Build, through a hand-off, so a proposal of it without one
     shows with Start off. */
  it.each([['pr_fix', true], ['feature', false], [null, false]] as const)(
    "lets a coordinator's Review proposal on %s start: %s", (workKind, startable) => {
      const proposal = parseAskProposal({ ...stored, flow_agent: 'review', work_kind: workKind });
      expect(proposal?.work_kind).toBe(workKind ?? undefined);
      expect(agentProposal({ kind: 'next_agent', proposal } as FactoryAsk)?.startable).toBe(startable);
    });

  it("reads a proposal's kind of work, and refuses one it doesn't know", () => {
    expect(parseAskProposal({ ...stored, work_kind: null })).not.toHaveProperty('work_kind');
    expect(() => parseAskProposal({ ...stored, work_kind: 'pr_fixes' })).toThrow(MalformedBody);
  });

  /* A hand-off's next agent starts on its card whatever its role, on Claude
     Code or the Codex engine. Cowork's own proposal of a later agent comes
     only as a hand-off, so without one it shows no card. */
  it.each([
    ['a hand-off of Build', { kind: 'next' }, {}, true],
    ['an Anton hand-off of Build', { kind: 'next' }, { harness: 'anton', launch_mode: null, effort: 'medium' }, true],
    ['a Codex engine hand-off of Build', { kind: 'next' }, { harness: 'codex_engine', launch_mode: null, effort: 'ultra' }, true],
    ['a hand-off with no start line', { kind: 'next' }, { start_line: ' ' }, null],
    ['an ended agent', { kind: 'ended' }, {}, null],
    ["Cowork's own Build with no hand-off", null, {}, null],
  ] as const)("reads %s's card with Start on: %s", (_label, handoff, fields, startable) => {
    const proposal = parseAskProposal({ ...stored, flow_agent: 'build', proposed_by_session_id: null, proposed_by_name: null, ...fields });
    const ask = { kind: 'next_agent', proposal, handoff: handoff && { ...handoff, flow_agent: 'start_work', report_written: true } } as FactoryAsk;
    expect(agentProposal(ask)?.startable ?? null).toBe(startable);
  });

  /* A Codex tab runs on the user's own sign-in with no launch mode, and a
     coordinator proposes later agents on Claude Code alone. */
  it.each([
    ['a first agent', 'start_work', null, true],
    ['a hand-off of Build', 'build', { kind: 'next' }, true],
    ["Cowork's own Build with no hand-off", 'build', null, null],
  ] as const)("shows a Codex tab proposal's card for %s with Start on: %s", (_label, flowAgent, handoff, startable) => {
    const proposal = parseAskProposal({ ...stored, flow_agent: flowAgent, harness: 'codex_tab', launch_mode: null, effort: 'ultra' });
    const ask = { kind: 'next_agent', proposal, handoff: handoff && { ...handoff, flow_agent: 'start_work', report_written: true } } as FactoryAsk;
    expect(agentProposal(ask)?.startable ?? null).toBe(startable);
    expect(agentProposal({ ...ask, proposal: { ...proposal!, launch_mode: 'own_login' } })).toBeNull();
  });

  /* The Codex engine starts a first agent alone, so a later agent's proposal
     on it shows no card. */
  it.each([['start_work', true], ['pr_review', true], ['build', null], ['answer', null]] as const)(
    "shows a Codex engine %s proposal's card with Start on: %s", (flowAgent, startable) => {
      const proposal = parseAskProposal({ ...stored, flow_agent: flowAgent, harness: 'codex_engine', launch_mode: null, effort: 'ultra' });
      expect(agentProposal({ kind: 'next_agent', proposal } as FactoryAsk)?.startable ?? null).toBe(startable);
      expect(agentProposal({ kind: 'next_agent', proposal: { ...proposal!, launch_mode: 'own_login' } } as FactoryAsk)).toBeNull();
    });
});

/* A coordinator's proposal of a later agent starts through its work item's
   open hand-off to the same agent, which names that agent in its proposal. */
/* Anton's write approval on a next-agent ask, as cowork-server's
   AntonWriteApproval dumps it. Auto starts an Anton writer only while it
   holds every write: on, with every write it can't check carded too. */
describe("a next-agent ask's Anton write approval", () => {
  it.each([
    ['on, carding every write', { on: true, unchecked: 'all' }, null],
    ['off', { on: false, unchecked: 'all' }, 'off'],
    ['on, with its own unchecked writes uncarded', { on: true, unchecked: 'own' }, 'unchecked'],
    ['on, with every unchecked write uncarded', { on: true, unchecked: 'off' }, 'unchecked'],
    ['on, in an Anton without the unchecked setting', { on: true, unchecked: null }, 'unread'],
  ] as const)('reads an approval that is %s, and says what keeps Auto from an Anton writer', (_label, value, gap) => {
    expect(parseAntonWriteApproval(value)).toEqual(value);
    expect(antonApprovalGap(parseAntonWriteApproval(value))).toBe(gap);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['an unchecked mode this build does not know', { on: true, unchecked: 'some' }],
    ['an on that is not a boolean', { on: 'yes', unchecked: 'all' }],
    ['a list', [true, 'all']],
  ])('reads an approval that is %s as one that can’t be read', (_label, value) => {
    expect(parseAntonWriteApproval(value)).toBeNull();
    expect(antonApprovalGap(parseAntonWriteApproval(value))).toBe('unread');
  });

  it("is read from the snapshot's ask, and left out where the ask carries none or one this build can't read", () => {
    const snapshotOf = (...asks: unknown[]) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: asks });
    const [held, unknown, none] = snapshotOf(
      ask('held', { kind: 'next_agent', anton_write_approval: { on: true, unchecked: 'all' } }),
      { ...ask('unknown', { kind: 'next_agent' }), anton_write_approval: { on: true, unchecked: 'some' } },
      ask('none', { kind: 'next_agent' }),
    ).open_asks;
    expect(held.anton_write_approval).toEqual({ on: true, unchecked: 'all' });
    expect(unknown).not.toHaveProperty('anton_write_approval');
    expect(none).not.toHaveProperty('anton_write_approval');
  });
});

describe("a coordinator's later-agent proposal's route", () => {
  const coordinator = {
    ask_id: 'ask-proposal', kind: 'next_agent', state: 'open', project_id: 'p1', work_item_id: '00000013-0000-4000-8000-000000000013', opened_seq: 5,
    proposal: parseAskProposal({ ...stored, flow_agent: 'answer' }),
  } as FactoryAsk;
  const handoff = {
    ask_id: 'ask-handoff', kind: 'next_agent', state: 'open', project_id: 'p1', work_item_id: '00000013-0000-4000-8000-000000000013', opened_seq: 9,
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: parseAskProposal({ ...stored, flow_agent: 'answer', proposed_by_session_id: null, proposed_by_name: null }),
  } as FactoryAsk;

  it('is the open hand-off to the same agent on the same work item', () => {
    expect(coordinatorRoute(coordinator, [coordinator, handoff])).toBe(handoff);
  });

  it.each([
    ['another agent', { proposal: { ...handoff.proposal!, flow_agent: 'build' } }],
    ['another work item', { work_item_id: '00000014-0000-4000-8000-000000000014' }],
    ['another project', { project_id: 'p2' }],
    ['a closed hand-off', { state: 'answered' }],
    ['a sign-off', { handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } }],
    ['a hand-off with no opening sequence', { opened_seq: undefined }],
    ['a hand-off with no start line', { proposal: { ...handoff.proposal!, start_line: ' ' } }],
  ] as const)('is none for %s', (_label, fields) => {
    expect(coordinatorRoute(coordinator, [coordinator, { ...handoff, ...fields } as FactoryAsk])).toBeNull();
  });

  it("is none for a first agent's proposal and for the hand-off itself", () => {
    const first = { ...coordinator, proposal: { ...coordinator.proposal!, flow_agent: 'start_work' } } as FactoryAsk;
    expect(coordinatorRoute(first, [first, { ...handoff, proposal: { ...handoff.proposal!, flow_agent: 'start_work' } } as FactoryAsk]))
      .toBeNull();
    expect(coordinatorRoute(handoff, [coordinator, handoff])).toBeNull();
  });
});

describe('an Anton ask', () => {
  /* As cowork-server's anton_stream adapter opens a question or a write
     approval: a question that names the chat and the question it answers. */
  const anton = ask('anton-1', { kind: 'question', source: 'anton_stream', harness: 'anton', session_id: 'conv-1',
    work_item_id: '00000012-0000-4000-8000-000000000012', conversation_id: 'conv-1', question_id: 'ask:1' });

  it('is a question from the anton_stream producer that names its chat and question, and shows on its work item', () => {
    expect(isAntonAsk(anton)).toBe(true);
    expect(isWorkItemCard(anton)).toBe(true);
  });

  it.each([
    ['another producer', { source: 'engine' as const }],
    ['another harness', { harness: 'codex_engine' as const }],
    ['a permission', { kind: 'permission' as const }],
    ['no chat', { conversation_id: null }],
    ['no question', { question_id: undefined }],
    ['an empty question id', { question_id: '' }],
  ])('is not one with %s', (_label, fields) => {
    expect(isAntonAsk({ ...anton, ...fields })).toBe(false);
  });

  it("answers an option by Anton's value, and by its label where it carries none", () => {
    expect(optionValue({ label: 'Postgres', description: 'primary', value: 'pg' })).toBe('pg');
    expect(optionValue({ label: 'peg', description: null })).toBe('peg');
    expect(optionValue({ label: 'peg', description: null, value: null })).toBe('peg');
  });
});

describe("a draft PR ask's push and PR", () => {
  it('reads every field, with no merge_after as none to wait on', () => {
    const merging = { ...DRAFT_PR, merge_after: ['mindsdb/cowork-server#12'], agent: 'review' };
    expect(parseDraftPr(merging)).toEqual(merging);
    expect(parseDraftPr({ ...DRAFT_PR, merge_after: undefined })).toEqual({ ...DRAFT_PR, merge_after: [] });
    /* The sidecar's model takes an empty body, so the card shows none. */
    expect(parseDraftPr({ ...DRAFT_PR, body: '' })?.body).toBe('');
  });

  it('reads the Depends-On lines the sidecar adds after the body, and none when it leaves the key off', () => {
    const tail = '\n\nDepends-On: https://github.com/mindsdb/cowork-server/pull/12';
    const draft = parseDraftPr({ ...DRAFT_PR, published_body_tail: tail });
    expect(draft).toEqual({ ...DRAFT_PR, published_body_tail: tail });
    expect(publishedBody(draft!)).toBe(DRAFT_PR.body + tail);
    expect(parseDraftPr(DRAFT_PR)).not.toHaveProperty('published_body_tail');
    expect(publishedBody(DRAFT_PR)).toBe(DRAFT_PR.body);
  });

  it('reads the open PR a push would update, and none when the sidecar leaves the key off', () => {
    expect(parseDraftPr({ ...DRAFT_PR, open_pr: 455 })).toEqual({ ...DRAFT_PR, open_pr: 455 });
    expect(parseDraftPr(DRAFT_PR)).not.toHaveProperty('open_pr');
    /* Without the number, the card would ask for a new PR that wouldn't open. */
    for (const open_pr of [0, -1, 4.5, '455', null]) expect(() => parseDraftPr({ ...DRAFT_PR, open_pr })).toThrow();
  });

  it('reads a missing draft PR as none', () => {
    expect(parseDraftPr(undefined)).toBeNull();
    expect(parseDraftPr(null)).toBeNull();
  });

  it("reads why an allow opened no PR, a missing value this build doesn't know as none, and keeps the reason", () => {
    expect(parseDraftPr({ ...DRAFT_PR, failure: { missing: 'contents', reason: 'No write access' } })?.failure)
      .toEqual({ missing: 'contents', reason: 'No write access' });
    expect(parseDraftPr({ ...DRAFT_PR, failure: { missing: null, reason: 'The branch moved.' } })?.failure)
      .toEqual({ missing: null, reason: 'The branch moved.' });
    expect(parseDraftPr({ ...DRAFT_PR, failure: { missing: 'billing', reason: 'GitHub suspended the account.' } })?.failure)
      .toEqual({ missing: null, reason: 'GitHub suspended the account.' });
    expect(parseDraftPr({ ...DRAFT_PR, failure: { reason: 'The branch moved.' } })?.failure).toEqual({ missing: null, reason: 'The branch moved.' });
  });

  it.each([
    ['null', null],
    ['a string', 'contents'],
    ['a list', [{ missing: 'contents', reason: 'No write access' }]],
    ['no reason', { missing: 'contents' }],
    ['a numeric reason', { missing: 'contents', reason: 7 }],
  ])('keeps the draft PR and drops a failure that is %s, which carries no reason to show', (_label, failure) => {
    expect(parseDraftPr({ ...DRAFT_PR, failure })).toEqual(DRAFT_PR);
    expect(readDraftPr({ ...DRAFT_PR, failure })).toEqual(DRAFT_PR);
  });

  it.each([
    ['a list', [DRAFT_PR]],
    ['a string', 'mindsdb/cowork'],
    ['no repo', { ...DRAFT_PR, repo: undefined }],
    ['a numeric head', { ...DRAFT_PR, head: 7 }],
    ['no base', { ...DRAFT_PR, base: null }],
    ['no title', { ...DRAFT_PR, title: undefined }],
    ['no body', { ...DRAFT_PR, body: null }],
    ['merge_after as one string', { ...DRAFT_PR, merge_after: 'mindsdb/cowork#12' }],
    ['merge_after with a number', { ...DRAFT_PR, merge_after: [12] }],
    ['merge_after as null', { ...DRAFT_PR, merge_after: null }],
    ['an unknown agent', { ...DRAFT_PR, agent: 'deploy' }],
    ['an agent that never calls the tool', { ...DRAFT_PR, agent: 'answer' }],
    ['no agent', { ...DRAFT_PR, agent: undefined }],
    ['a numeric tail', { ...DRAFT_PR, published_body_tail: 12 }],
    ['a null tail', { ...DRAFT_PR, published_body_tail: null }],
  ])('refuses a draft PR with %s', (_label, value) => {
    expect(() => parseDraftPr(value)).toThrow(MalformedBody);
    expect(readDraftPr(value)).toBeNull();
  });

  it("is read from the snapshot's ask, refuses a malformed one there, and is absent on every other ask", () => {
    const snapshotOf = (...asks: unknown[]) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: asks });
    const [draft, permission, people] = snapshotOf(draftPrAsk('draft'), ask('permission'), ask('people', { kind: 'reaches_people' })).open_asks;
    expect(draft.draft_pr).toEqual(DRAFT_PR);
    expect(isDraftPrAsk(draft)).toBe(true);
    expect(isWorkItemCard(draft)).toBe(true);
    expect(permission).not.toHaveProperty('draft_pr');
    expect(isDraftPrAsk(permission)).toBe(false);
    expect(people).not.toHaveProperty('draft_pr');
    expect(isDraftPrAsk(people)).toBe(false);
    expect(() => snapshotOf(draftPrAsk('draft', {}, { agent: 'deploy' as never }))).toThrow(MalformedBody);
  });

  it('is a draft PR ask only on a reaches_people ask', () => {
    expect(isDraftPrAsk({ ...draftPrAsk('draft'), kind: 'permission' })).toBe(false);
  });
});

describe("a rule card's item", () => {
  it('reads a repository fact: its scope, repository, short name and command, with no quote or kind', () => {
    expect(RULE_SCOPES).toEqual(['global', 'project', 'repository']);
    expectTypeOf<RuleItem['scope']>().toEqualTypeOf<'global' | 'project' | 'repository'>();
    expectTypeOf<Extract<RuleItem, { scope: 'repository' }>>().toEqualTypeOf<RepositoryFactItem>();
    expectTypeOf<RepositoryFactItem['slot']>().toEqualTypeOf<'lessons'>();
    expectTypeOf<RepositoryFactItem['repo']>().toEqualTypeOf<string>();
    expectTypeOf<RepositoryFactItem['repo_name']>().toEqualTypeOf<string>();
    expectTypeOf<RepositoryFactItem['command']>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<RepositoryFactItem['evidence_seq']>().toEqualTypeOf<number | null | undefined>();
    const fact = {
      slot: 'lessons', text: 'Run the tests with uv run pytest -x.', rule_kind: null, quote: null, quote_turn_id: null, quote_at: null,
      scope: 'repository', repo: 'github.com/mindsdb/cowork-server', repo_name: 'cowork-server', command: null,
      evidence_seq: 41, replaces: null, learned_by_anton: false,
    } satisfies RuleItem;
    expect(RULE_SCOPES).toContain(fact.scope);
  });

  it('reads an ordinary rule that carries none of the repository fields, as the sidecar sends it', () => {
    const rule = {
      slot: 'rules', text: 'Use a retry limit.', rule_kind: 'always', quote: 'cap retries at three', quote_turn_id: 'turn-5',
      scope: 'project', replaces: null, learned_by_anton: false,
    } satisfies RuleItem;
    expect(rule).not.toHaveProperty('repo');
    expect(rule).not.toHaveProperty('repo_name');
    expect(rule).not.toHaveProperty('command');
    expect(rule).not.toHaveProperty('evidence_seq');
    expectTypeOf<Exclude<RuleItem, { scope: 'repository' }>>().toEqualTypeOf<QuotedRuleItem>();
    expectTypeOf<QuotedRuleItem['scope']>().toEqualTypeOf<'global' | 'project'>();
    expectTypeOf<QuotedRuleItem['repo']>().toEqualTypeOf<undefined>();
    expectTypeOf<QuotedRuleItem['repo_name']>().toEqualTypeOf<undefined>();
  });
});

describe("an open ask's plan picks, Auto answer and suggested option", () => {
  const snapshotOf = (...asks: unknown[]) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: asks }).open_asks;
  const picks = { running_effort: 'high', running_ultracode: false, suggested_effort: 'max', suggested_ultracode: true };

  it('reads plan_picks, with a missing suggestion as none', () => {
    expect(parsePlanPicks(picks)).toEqual(picks);
    expect(parsePlanPicks({ running_effort: null, running_ultracode: true })).toEqual({
      running_effort: null, running_ultracode: true, suggested_effort: null, suggested_ultracode: null,
    } satisfies PlanPicks);
    expect(parsePlanPicks(undefined)).toBeUndefined();
    expect(parsePlanPicks(null)).toBeUndefined();
  });

  it.each([
    ['a level no Claude Code effort names', { ...picks, running_effort: 'ultra' }],
    ['a running Ultracode out of type', { ...picks, running_ultracode: 'yes' }],
    ['a suggested level no Claude Code effort names', { ...picks, suggested_effort: 'ultra' }],
    ['a suggested Ultracode out of type', { ...picks, suggested_ultracode: 1 }],
    ['a list', [picks]],
    ['a string', 'high'],
  ])('reads plan_picks with %s as none, and the ask still reads', (_case, value) => {
    expect(parsePlanPicks(value)).toBeUndefined();
    const [row] = snapshotOf(ask('plan', { kind: 'plan_review', plan_picks: value as PlanPicks }));
    expect(row.ask_id).toBe('plan');
    expect(row).not.toHaveProperty('plan_picks');
  });

  it("reads each Auto decision, with an answer's option, and a plan's approval as shown", () => {
    expect(parseAutoAnswer({ decision: 'start' })).toEqual({ decision: 'start' });
    expect(parseAutoAnswer({ decision: 'sign_off' })).toEqual({ decision: 'sign_off' });
    expect(parseAutoAnswer({ decision: 'approve_review_edits', option: 'ignored' })).toEqual({ decision: 'approve_review_edits' });
    expect(parseAutoAnswer({ decision: 'plan_accepted' })).toEqual({ decision: 'plan_accepted' });
    expect(parseAutoAnswer({ decision: 'plan_accepted', restart: null })).toEqual({ decision: 'plan_accepted' });
    /* Auto never restarts a plan's agent: a restart an older sidecar sends beside the approval reads as none. */
    expect(parseAutoAnswer({ decision: 'plan_accepted', restart: { effort: 'max', ultracode: true } })).toEqual({ decision: 'plan_accepted' });
    expect(parseAutoAnswer({ decision: 'plan_accepted', restart: { effort: 'ultra' } })).toEqual({ decision: 'plan_accepted' });
    expect(parseAutoAnswer({ decision: 'answer', option: 'Streaming' })).toEqual({ decision: 'answer', option: 'Streaming' });
  });

  it.each([
    ['no field', undefined],
    ['null', null],
    ['a decision this build does not know', { decision: 'send_back' }],
    ['no decision', { option: 'Streaming' }],
    ['an answer that names no option', { decision: 'answer' }],
    ['an answer whose option is empty', { decision: 'answer', option: '' }],
  ])('reads %s as no Auto answer, and the ask waits on the user', (_case, value) => {
    expect(parseAutoAnswer(value)).toBeUndefined();
    const [row] = snapshotOf(ask('auto', { kind: 'sign_off', auto: value as AutoAnswer }));
    expect(row.ask_id).toBe('auto');
    expect(row).not.toHaveProperty('auto');
  });

  it('keeps a suggested option only when it names one of the options', () => {
    const question = (suggested: unknown) => ({
      text: 'Which parser?', options: [{ label: 'peg', description: null }, { label: 'regex', description: null }], multi_select: false, is_other: false, suggested,
    });
    const [named, unknown, typed, none] = snapshotOf(
      ask('a', { kind: 'question', questions: [question('regex') as AskQuestion] }),
      ask('b', { kind: 'question', questions: [question('lalr') as AskQuestion] }),
      ask('c', { kind: 'question', questions: [question(3) as AskQuestion] }),
      ask('d', { kind: 'question', questions: [question(undefined) as AskQuestion] }),
    );
    expect(named.questions[0].suggested).toBe('regex');
    expect(unknown.questions[0]).not.toHaveProperty('suggested');
    expect(typed.questions[0]).not.toHaveProperty('suggested');
    expect(none.questions[0]).not.toHaveProperty('suggested');
  });
});

/* A stream frame of a version a session saved to a Library page, as
   cowork-server's ReportWritten event carries it: the envelope's work item
   and source, and the page, kind and version in its data. */
describe("a report.written frame", () => {
  const frame = (data: unknown, envelope: Record<string, unknown> = {}) => ({
    kind: 'report.written', seq: 14, project_id: 'p1', session_id: 'build-1', harness: 'claude_code', source: 'mcp',
    work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', data, ...envelope,
  });
  const UPDATE = { page_id: 'pg_findings', report_kind: 'findings', version: 4, concurrent_with: 3, concurrent_actor: 'external', actor_name: 'review-8b2d' };

  it('reads the work item and source from the envelope, and the page, kind and version from the data', () => {
    expect(parseReportWritten(frame(UPDATE))).toEqual({
      work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', source: 'mcp', page_id: 'pg_findings', report_kind: 'findings',
      version: 4, concurrent_with: 3, concurrent_actor: 'external', actor_name: 'review-8b2d',
    });
    /* An append to a work item's note, as a coordinator makes, with the fields its data leaves out. */
    expect(parseReportWritten(frame({ page_id: 'pg_note', report_kind: 'user_story', version: 2 }))).toEqual({
      work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', source: 'mcp', page_id: 'pg_note', report_kind: 'user_story',
      version: 2, concurrent_with: null, concurrent_actor: null, actor_name: null,
    });
    /* An event stored before events carried versions, on no work item, from a source this build doesn't know. */
    expect(parseReportWritten(frame({ page_id: 'pg_note', report_kind: 'user_story', version: null }, { work_item_id: null, source: 'later' })))
      .toMatchObject({ work_item_id: null, source: null, version: null });
    /* An actor kind this build doesn't know says only that two saves raced. */
    expect(parseReportWritten(frame({ ...UPDATE, concurrent_actor: 'robot', actor_name: '' })))
      .toMatchObject({ concurrent_with: 3, concurrent_actor: null, actor_name: null });
  });

  it.each([
    ['data that names no page', frame({ report_kind: 'user_story', version: 2 })],
    ['a version that is no whole number from 1', frame({ ...UPDATE, version: '4' })],
    ['a raced version that is no whole number from 1', frame({ ...UPDATE, concurrent_with: 0 })],
    ['a work item that is no string', frame(UPDATE, { work_item_id: 42 })],
    ['a kind that is no string', frame({ ...UPDATE, report_kind: ['findings'] })],
    ['data that is no object', frame('pg_findings')],
    ['data that is null', frame(null)],
  ])('reads %s as no report.written, which its readers ignore', (_bad, bad) => {
    expect(parseReportWritten(bad)).toBeNull();
  });

  it('reads a frame of another kind as none', () => {
    expect(parseReportWritten({ ...frame(UPDATE), kind: 'tray_send.changed' })).toBeNull();
    expect(parseReportWritten(null)).toBeNull();
  });
});
