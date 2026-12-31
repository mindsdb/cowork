import { FACTORY_SEARCH_TYPES, type FactoryAgentHit, type FactorySearchHit, type FactoryWorkItemHit } from '../../../../shared/factory-contract';
import { effortLabel } from '../../code/reasoning';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { harnessName } from '../harness/harnessName';
import { agentNamesTogether, type AgentRef } from '../agents/agentNames';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { shownStep } from '../agentSteps';
import { dateTitle, dayLabel, pickParts, type Translate } from '../inbox/inboxLabels';
import { workItemStanding } from '../inbox/inboxModel';
import { agentChip, agentChipKey, type AgentChipState } from '../inbox/agentControl';
import { agentPlace, agentWork, stepAnswered, type AgentWork } from '../inbox/stageState';
import { progressAgent } from '../inbox/progress';
import { folderOfPath, pageGroup } from '../library/pages';

const groups = {
  work_item: 'factoryInbox:workItems',
  agent: 'factoryAgents:title',
  page: 'factoryLibrary:title',
  message: 'agent.messages',
};

const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');

/* A work item row's subtitle, with a to-do's full date for the row's hover
   while the subtitle names the day it was added. */
function workItemLine(hit: FactoryWorkItemHit, t: Translate, now: number, locale: string, snapshot: InboxSnapshot | null): Pick<SearchRow, 'subtitle' | 'dateHover'> {
  const kind = hit.work_kind && t('factoryInbox:workKinds.' + hit.work_kind);
  const snoozed = hit.snoozed_until && Date.parse(hit.snoozed_until) > now;
  const reminder = snoozed && t('search.reminded');
  const standing = workItemStanding(hit, hit.needs_you, hit.running);
  if (standing === 'done' || standing === 'combined' || standing === 'dropped') {
    // updated_at also changes on later edits. The sidecar does not report the closure time.
    return { subtitle: join(kind, t('factoryInbox:state.' + standing)) };
  }
  if (hit.item_type === 'todo') {
    const dated = !reminder && !Number.isNaN(Date.parse(hit.created_at));
    const added = dated && t('factoryInbox:row.added', { day: dayLabel(hit.created_at, now, locale) });
    return { subtitle: join(t('factoryInbox:state.todo'), reminder || added), dateHover: dated ? dateTitle(hit.created_at, locale) : undefined };
  }
  const role = progressAgent(hit);
  const agent = role && t('factoryInbox:agents.' + role);
  /* A step the user's answer finished is behind the agent, as the Inbox's lists read it. */
  const place = agentPlace(snapshot, { work_item_id: hit.id });
  const answered = place?.item.agent_step === hit.agent_step && stepAnswered(place);
  const stored = answered ? null : shownStep(role, hit.work_kind, hit.agent_step);
  const step = stored && (hit.agent_step_label || t('factoryInbox:steps.' + stored, { defaultValue: stored.replaceAll('_', ' ') }));
  let activity: string | undefined;
  if (standing === 'idle') activity = t('factoryInbox:groups.idle');
  if (standing === 'in_progress') activity = t('agent.running').toLocaleLowerCase(locale);
  if (standing === 'todos') activity = t('factoryInbox:state.todoDraft');
  return { subtitle: join(kind, agent, step, reminder || activity) };
}

type SearchRow = FactorySearchHit & {
  subtitle: string;
  /* The full date and time of the day the subtitle names, for the row's hover. */
  dateHover?: string;
  statusLabel?: string | false;
  needsAttention?: boolean;
};

/* The agents a hit names, as the results name them together. */
interface HitNames { agent?: string; recipient?: string; coordinator?: boolean }

/* Agents and a page's writer are told apart on their own work item, which
   their second line names, and a coordinator on its project. A message names
   two agents and only its sender's work item, so messages tell every agent
   they name apart. */
function hitNames(hits: readonly FactorySearchHit[], t: Translate, snapshot: InboxSnapshot | null): HitNames[] {
  const refs: { hit: number; slot: 'agent' | 'recipient'; group: string; ref: AgentRef }[] = [];
  hits.forEach((hit, index) => {
    const projectId = hit.project_id;
    if (hit.type === 'agent') {
      refs.push({ hit: index, slot: 'agent', group: 'agent:' + (hit.work_item_title ?? projectId), ref: { sessionId: hit.id, name: hit.title, projectId } });
    } else if (hit.type === 'page' && !hit.writer_is_user && (hit.writer || hit.writer_name)) {
      refs.push({ hit: index, slot: 'agent', group: 'page:' + hit.work_item_title, ref: { name: hit.writer_name ?? '', flowAgent: hit.writer, projectId } });
    } else if (hit.type === 'message') {
      refs.push({ hit: index, slot: 'agent', group: 'message', ref: { sessionId: hit.sender_id, name: hit.sender_name, projectId } });
      if (hit.recipient_name && !hit.recipient_fallback && hit.recipient_name !== 'user') {
        refs.push({ hit: index, slot: 'recipient', group: 'message', ref: { name: hit.recipient_name, projectId } });
      }
    }
  });
  const names: HitNames[] = hits.map(hit => ({
    coordinator: hit.type === 'agent' && snapshot?.sessions.find(session => session.session_id === hit.id)?.flow_agent === 'coordinator',
  }));
  for (const group of new Set(refs.map(entry => entry.group))) {
    const together = refs.filter(entry => entry.group === group);
    agentNamesTogether(t, snapshot, together.map(entry => entry.ref))
      .forEach((name, index) => { names[together[index].hit][together[index].slot] = name; });
  }
  return names;
}

/* What an agent reads where the snapshot doesn't list it, as for another
   account's: its group's word, with no stage to say whether it finished and
   no line to say whether it paused. */
const UNLISTED_WORK: Readonly<Record<FactoryAgentHit['group'], AgentWork>> = {
  needs_you: 'needs_you', working: 'working', idle: 'stopped', stopped: 'stopped', ended: 'done',
};

function hitChip(hit: FactoryAgentHit, snapshot: InboxSnapshot | null): AgentChipState {
  const agent = snapshot?.sessions.find(session => session.session_id === hit.id);
  if (!snapshot || !agent) return UNLISTED_WORK[hit.group];
  return agentChip(agent, agentWork(agent, agentPlace(snapshot, agent), snapshot.open_asks));
}

function row(hit: FactorySearchHit, t: Translate, now: number, locale: string, models: readonly ModelPickerSource[] | undefined, names: HitNames,
  snapshot: InboxSnapshot | null): SearchRow {
  switch (hit.type) {
    case 'work_item':
      return { ...hit, ...workItemLine(hit, t, now, locale, snapshot), needsAttention: hit.needs_you,
        statusLabel: hit.needs_you && t('factoryInbox:groups.needsYou') };
    case 'agent': {
      const chip = hitChip(hit, snapshot);
      const state = t('factoryInbox:' + agentChipKey(chip));
      /* An Anton agent reads as its Agents row does: "Anton · Sonnet 5.5", with no effort. */
      const picks = pickParts({
        harness: hit.harness,
        model: hit.model,
        harnessName: harnessName(t, hit.harness, hit.launch_mode) ?? hit.harness,
        effortName: hit.effort ? effortLabel(hit.effort) : null,
      }, models);
      /* A coordinator works on no work item, so its project says which it is. */
      const where = hit.work_item_title ? t('search.onWorkItem', { title: hit.work_item_title }) : names.coordinator && hit.project_name;
      return { ...hit, title: names.agent ?? hit.title, subtitle: join(where, ...picks),
        statusLabel: state, needsAttention: chip === 'needs_you' };
    }
    case 'page': {
      const group = pageGroup(hit.kind);
      const kind = group ? t('factoryLibrary:kind.' + group) : t('search.page');
      const writer = hit.writer_is_user ? t('factoryLibrary:history.you') : names.agent;
      return { ...hit, subtitle: join(kind, writer, hit.work_item_title) };
    }
    case 'message': {
      const question = /[?？؟]$/.test(hit.title.trimEnd());
      const message = { sender: names.agent ?? hit.sender_name, subject: hit.title };
      /* A session Cowork doesn't host reads by its own name, even when the user or an agent has that name too. */
      const recipient = hit.recipient_fallback ? hit.recipient_name : names.recipient;
      const title = hit.recipient_name === 'user' && !hit.recipient_fallback
        ? t(question ? 'search.questionToUser' : 'search.messageToUser', message)
        : t(question ? 'search.questionTitle' : 'search.messageTitle', { ...message, recipient: recipient || t('search.unknownRecipient') });
      const dated = !Number.isNaN(Date.parse(hit.created_at));
      return { ...hit, title, subtitle: join(t('search.message'), hit.work_item_title, dated && dayLabel(hit.created_at, now, locale)),
        dateHover: dated ? dateTitle(hit.created_at, locale) : undefined };
    }
  }
}

function distinguishResults(items: SearchRow[]) {
  // Each group contains at most 25 rows. Compare their displayed labels after localization.
  return items.map(item => {
    const project = item.project_id ?? item.project_name;
    const collisions = items.filter(other => other !== item && other.title === item.title && other.subtitle === item.subtitle
      && other.statusLabel === item.statusLabel);
    if (!collisions.length) return item;
    // Older sidecars may omit both project fields. The result ID still identifies the destination.
    if (!project) return { ...item, subtitle: join(item.subtitle, item.id) };
    const sameProject = (other: SearchRow) => (other.project_id ?? other.project_name) === project;
    const otherProjects = collisions.filter(other => !sameProject(other));
    let subtitle = item.subtitle;
    if (otherProjects.length) {
      const needsId = otherProjects.some(other => other.project_name === item.project_name);
      subtitle = join(subtitle, item.project_name, (!item.project_name || needsId) && item.project_id);
    }
    if (item.type === 'page' && item.kind === 'image' && collisions.some(sameProject)) {
      subtitle = join(subtitle, item.path ? folderOfPath(item.path) || './' : item.id);
    }
    return { ...item, subtitle };
  });
}

/** `snapshot` is the Inbox's, whose sessions say each agent's kind.
 * The section order is fixed; each section preserves the sidecar’s match ranking.
 * `models` is Cowork's composer catalog, which names an Anton agent's model,
 * or undefined when the host has none. */
export function searchGroups(results: FactorySearchHit[], t: Translate, locale: string,
  models: readonly ModelPickerSource[] | undefined, snapshot: InboxSnapshot | null = null, now = Date.now()) {
  return FACTORY_SEARCH_TYPES.flatMap(type => {
    const hits = results.filter(hit => hit.type === type);
    const names = hitNames(hits, t, snapshot);
    const items = hits.map((hit, index) => row(hit, t, now, locale, models, names[index], snapshot));
    return items.length ? [{ key: type, label: t(groups[type]), items: distinguishResults(items) }] : [];
  });
}
