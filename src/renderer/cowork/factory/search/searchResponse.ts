import {
  FACTORY_SEARCH_TYPES, FLOW_AGENTS, PROPOSAL_LAUNCH_MODES, SESSION_STATES, WORK_KINDS, type FactorySearchHit,
} from '../../../../shared/factory-contract';
import { AGENT_GROUPS } from '../inbox/inboxModel';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

function nullableText(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new MalformedBody();
  return value.trim() ? value : null;
}
const role = (value: unknown) => value === null ? null : oneOf(FLOW_AGENTS, value);

function readHit(value: unknown): FactorySearchHit {
  const row = record(value);
  const type = oneOf(FACTORY_SEARCH_TYPES, row.type);
  const base = { id: text(row.id), title: text(row.title),
    project_id: nullableText(row.project_id ?? null), project_name: nullableText(row.project_name ?? null) };
  switch (type) {
    case 'work_item':
      if (typeof row.needs_you !== 'boolean' || typeof row.running !== 'boolean') throw new MalformedBody();
      return { ...base, type, needs_you: row.needs_you, running: row.running,
        item_type: oneOf(['todo', 'work_item'] as const, row.item_type),
        state: oneOf(['draft', 'in_progress', 'done', 'dropped', 'combined'] as const, row.state),
        work_kind: row.work_kind === null ? null : oneOf(WORK_KINDS, row.work_kind),
        flow_step: role(row.flow_step), agent_step: nullableText(row.agent_step),
        agent_step_label: nullableText(row.agent_step_label ?? null),
        created_at: text(row.created_at), updated_at: text(row.updated_at), snoozed_until: nullableText(row.snoozed_until) };
    case 'agent':
      return { ...base, type, work_item_title: nullableText(row.work_item_title),
        harness: oneOf(['claude_code', 'codex_tab', 'codex_engine', 'anton'] as const, row.harness),
        launch_mode: row.launch_mode == null ? null : oneOf(PROPOSAL_LAUNCH_MODES, row.launch_mode),
        model: nullableText(row.model), effort: nullableText(row.effort), state: oneOf(SESSION_STATES, row.state), group: oneOf(AGENT_GROUPS, row.group) };
    case 'page':
      if (row.writer_is_user !== undefined && typeof row.writer_is_user !== 'boolean') throw new MalformedBody();
      return { ...base, type, kind: text(row.kind), ...(row.path == null ? {} : { path: text(row.path) }),
        writer: role(row.writer), work_item_title: nullableText(row.work_item_title),
        writer_name: nullableText(row.writer_name ?? null), writer_is_user: row.writer_is_user ?? false };
    case 'message':
      return { ...base, type, sender_id: text(row.sender_id), sender_name: text(row.sender_name), recipient_name: nullableText(row.recipient_name),
        recipient_fallback: row.recipient_fallback == null ? null : oneOf(['claude_session'] as const, row.recipient_fallback),
        work_item_title: nullableText(row.work_item_title), created_at: text(row.created_at) };
  }
}

export function parseFactorySearchResponse(value: unknown): { results: FactorySearchHit[] } {
  const data = record(value);
  if (!Array.isArray(data.results)) throw new MalformedBody();
  return { results: data.results.map(readHit) };
}
