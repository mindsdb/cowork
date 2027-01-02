import { execFileSync } from 'node:child_process';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH,
  FACTORY_COORDINATOR_REPLACEMENTS_PATH,
  REPLACE_HOLD_CHECKS,
  REPLACEMENT_PENDING,
  type AcceptedChecks,
  type CoordinatorLifecycle,
  type CoordinatorLifecycleAction,
  type CoordinatorStartedFrom,
  type ReadyReplacement,
  type ReplaceCheck,
  type ReplaceCheckout,
  type ReplaceHold,
  type ReplaceHoldRequest,
} from './factory-contract';

const ACCEPTED = {
  acknowledged_warnings: [{ code: 'codex_folder_trust_unknown', level: 'warning', detail: { folder: '~/src/app' } }],
  skill_warning_revision: 'rev-2',
  codex_checkouts: [{ path: '~/src/app', base_ref: 'main', include_copy: false }],
} satisfies AcceptedChecks;
const ACTION = {
  project_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', session_id: 'coord-1', ask_id: 'ask-1', action: 'accept', accepted: ACCEPTED,
} satisfies CoordinatorLifecycleAction;
const HOLD = { code: REPLACE_HOLD_CHECKS, go: null, reason: null, checks: [{ code: 'codex_missing', level: 'refusal' }] } satisfies ReplaceHold;
const HOLD_REQUEST = { project_id: ACTION.project_id, session_id: 'coord-1', ask_id: 'ask-1', hold: HOLD } satisfies ReplaceHoldRequest;

/* Each list names every field of its desktop type, so the paired sidecar's
   model must hold the same names. */
const FIELDS = {
  LaunchCheck: ['code', 'detail', 'level'] as const satisfies readonly (keyof ReplaceCheck)[],
  CodexCheckout: ['base_ref', 'include_copy', 'path'] as const satisfies readonly (keyof ReplaceCheckout)[],
  AcceptedChecks: ['acknowledged_warnings', 'codex_checkouts', 'skill_warning_revision'] as const satisfies readonly (keyof AcceptedChecks)[],
  ReplaceHold: ['checks', 'code', 'go', 'reason'] as const satisfies readonly (keyof ReplaceHold)[],
  LifecycleAction: ['accepted', 'action', 'ask_id', 'project_id', 'session_id'] as const satisfies readonly (keyof CoordinatorLifecycleAction)[],
  LifecycleCard: ['ask_id', 'hold', 'kind', 'note', 'replace_refused', 'session_id', 'stage', 'stopped_at'] as const satisfies readonly (keyof CoordinatorLifecycle)[],
  ReadyReplacement: ['accepted', 'ask_id', 'harness', 'page_id', 'project_id', 'session_id', 'version'] as const satisfies readonly (keyof ReadyReplacement)[],
  HoldRequest: ['ask_id', 'hold', 'project_id', 'session_id'] as const satisfies readonly (keyof ReplaceHoldRequest)[],
  CoordinatorStartedFrom: ['page_id', 'version', 'writer_name', 'written_at'] as const satisfies readonly (keyof CoordinatorStartedFrom)[],
};

describe('the coordinator replacement contract', () => {
  it('names every field of each type', () => {
    expectTypeOf<keyof AcceptedChecks>().toEqualTypeOf<(typeof FIELDS.AcceptedChecks)[number]>();
    expectTypeOf<keyof ReplaceHold>().toEqualTypeOf<(typeof FIELDS.ReplaceHold)[number]>();
    expectTypeOf<keyof CoordinatorLifecycleAction>().toEqualTypeOf<(typeof FIELDS.LifecycleAction)[number]>();
    expectTypeOf<keyof CoordinatorLifecycle>().toEqualTypeOf<(typeof FIELDS.LifecycleCard)[number]>();
    expectTypeOf<keyof ReadyReplacement>().toEqualTypeOf<(typeof FIELDS.ReadyReplacement)[number]>();
    expectTypeOf<keyof ReplaceHoldRequest>().toEqualTypeOf<(typeof FIELDS.HoldRequest)[number]>();
    expectTypeOf<keyof CoordinatorStartedFrom>().toEqualTypeOf<(typeof FIELDS.CoordinatorStartedFrom)[number]>();
    expect(FACTORY_COORDINATOR_REPLACEMENTS_PATH).toBe('/api/v1/factory/coordinator/replacements');
    expect(FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH).toBe('/api/v1/factory/coordinator/replacements/hold');
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the paired sidecar's models, paths and refusal", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory import contract',
      'from cowork.factory import coordinator_lifecycle as lifecycle',
      'from cowork.factory.coordinator import CoordinatorStartedFrom',
      'from cowork.factory.note_continuation import REPLACEMENT_PENDING',
      'action, hold_request = json.load(sys.stdin)',
      'models = {"LaunchCheck": lifecycle.LaunchCheck, "CodexCheckout": lifecycle.CodexCheckout,',
      '          "AcceptedChecks": lifecycle.AcceptedChecks, "ReplaceHold": lifecycle.ReplaceHold,',
      '          "LifecycleAction": lifecycle.LifecycleAction, "LifecycleCard": lifecycle.LifecycleCard,',
      '          "ReadyReplacement": lifecycle.ReadyReplacement, "HoldRequest": lifecycle.HoldRequest,',
      '          "CoordinatorStartedFrom": CoordinatorStartedFrom}',
      'parsed = lifecycle.LifecycleAction.model_validate(action)',
      'held = lifecycle.HoldRequest.model_validate(hold_request)',
      'print(json.dumps({',
      '    "fields": {name: sorted(model.model_fields) for name, model in models.items()},',
      '    "stages": list(lifecycle.LifecycleCard.model_fields["stage"].annotation.__args__),',
      '    "actions": list(lifecycle.LifecycleAction.model_fields["action"].annotation.__args__),',
      '    "action": parsed.model_dump(mode="json"),',
      '    "hold": held.hold.model_dump(mode="json"),',
      '    "paths": [contract.FACTORY_COORDINATOR_REPLACEMENTS_PATH, contract.FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH],',
      '    "pending": REPLACEMENT_PENDING,',
      '}))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000, input: JSON.stringify([ACTION, HOLD_REQUEST]) });
    const answer = JSON.parse(output);
    expect(answer.fields).toEqual(Object.fromEntries(Object.entries(FIELDS).map(([name, fields]) => [name, [...fields].sort()])));
    expect(answer.stages).toEqual(['offer', 'writing', 'starting', 'held'] satisfies CoordinatorLifecycle['stage'][]);
    expect(answer.actions).toEqual(['replace', 'cancel', 'accept', 'retry'] satisfies CoordinatorLifecycleAction['action'][]);
    expect(answer.action.accepted).toEqual(ACCEPTED);
    expect(answer.hold).toEqual(HOLD);
    expect(answer.paths).toEqual([FACTORY_COORDINATOR_REPLACEMENTS_PATH, FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH]);
    expect(answer.pending).toBe(REPLACEMENT_PENDING);
  }, 30_000);
});
