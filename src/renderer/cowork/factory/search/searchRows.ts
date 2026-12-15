import { FACTORY_SEARCH_TYPES, type FactorySearchHit, type FactoryWorkItemHit } from '../../../../shared/factory-contract';
import { effortLabel } from '../../code/reasoning';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { harnessLabel } from '../agents/agentsLabels';
import { shownStep } from '../agentSteps';
import { dateTitle, dayLabel, pickParts, type Translate } from '../inbox/inboxLabels';
import { workItemStanding } from '../inbox/inboxModel';
import { progressAgent } from '../inbox/progress';
import { pageGroup } from '../library/pages';

const groups = {
  work_item: 'factoryInbox:workItems',
  agent: 'factoryAgents:title',
  page: 'factoryLibrary:title',
  message: 'agent.messages',
};

const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');

/* A work item row's subtitle, with a to-do's full date for the row's hover
   while the subtitle names the day it was added. */
function workItemLine(hit: FactoryWorkItemHit, t: Translate, now: number, locale: string): Pick<SearchRow, 'subtitle' | 'dateHover'> {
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
  const stored = shownStep(role, hit.work_kind, hit.agent_step);
  const step = stored && t('factoryInbox:steps.' + stored, { defaultValue: stored.replaceAll('_', ' ') });
  let activity: string | undefined;
  if (standing === 'idle') activity = t('factoryInbox:groups.idle');
  if (standing === 'in_progress') activity = t('agent.running').toLocaleLowerCase(locale);
  if (standing === 'todos') activity = t('factoryInbox:steps.draft');
  return { subtitle: join(kind, agent, step, reminder || activity) };
}

type SearchRow = FactorySearchHit & {
  subtitle: string;
  /* The full date and time of the day the subtitle names, for the row's hover. */
  dateHover?: string;
  statusLabel?: string | false;
  needsAttention?: boolean;
};

function row(hit: FactorySearchHit, t: Translate, now: number, locale: string, models: readonly ModelPickerSource[] | undefined): SearchRow {
  switch (hit.type) {
    case 'work_item':
      return { ...hit, ...workItemLine(hit, t, now, locale), needsAttention: hit.needs_you,
        statusLabel: hit.needs_you && t('factoryInbox:groups.needsYou') };
    case 'agent': {
      const state = t('factoryInbox:agentStates.' + hit.state, { defaultValue: t('factoryAgents:groups.' + hit.group) });
      /* An Anton agent reads as its Agents row does: "Anton · Sonnet 5.5", with no effort. */
      const picks = pickParts({
        harness: hit.harness,
        model: hit.model,
        harnessName: harnessLabel((k, vars) => t('factoryAgents:' + k, vars), hit.harness),
        effortName: hit.effort ? effortLabel(hit.effort) : null,
      }, models);
      return { ...hit, subtitle: join(hit.work_item_title && t('search.onWorkItem', { title: hit.work_item_title }), ...picks),
        statusLabel: state, needsAttention: hit.group === 'needs_you' };
    }
    case 'page': {
      const group = pageGroup(hit.kind);
      const kind = group ? t('factoryLibrary:kind.' + group) : t('search.page');
      const writer = hit.writer_is_user ? t('factoryLibrary:history.you') : hit.writer_name || (hit.writer && t('factoryLibrary:writers.' + hit.writer));
      return { ...hit, subtitle: join(kind, writer, hit.work_item_title) };
    }
    case 'message': {
      const question = /[?？؟]$/.test(hit.title.trimEnd());
      const message = { sender: hit.sender_name, subject: hit.title };
      const title = hit.recipient_name === 'user'
        ? t(question ? 'search.questionToUser' : 'search.messageToUser', message)
        : t(question ? 'search.questionTitle' : 'search.messageTitle', { ...message, recipient: hit.recipient_name || t('search.unknownRecipient') });
      const dated = !Number.isNaN(Date.parse(hit.created_at));
      return { ...hit, title, subtitle: join(t('search.message'), hit.work_item_title, dated && dayLabel(hit.created_at, now, locale)),
        dateHover: dated ? dateTitle(hit.created_at, locale) : undefined };
    }
  }
}

function distinguishProjects(items: SearchRow[]) {
  // Each group contains at most 25 rows. Compare their displayed labels after localization.
  return items.map(item => {
    const project = item.project_id ?? item.project_name;
    const collisions = items.filter(other => other !== item && other.title === item.title && other.subtitle === item.subtitle
      && other.statusLabel === item.statusLabel && (!project || (other.project_id ?? other.project_name) !== project));
    if (!collisions.length) return item;
    // Older sidecars may omit both project fields. The result ID still identifies the destination.
    if (!project) return { ...item, subtitle: join(item.subtitle, item.id) };
    const needsId = collisions.some(other => other.project_name === item.project_name);
    return { ...item, subtitle: join(item.subtitle, item.project_name, (!item.project_name || needsId) && item.project_id) };
  });
}

/** The section order is fixed; each section preserves the sidecar’s match ranking.
 * `models` is Cowork's composer catalog, which names an Anton agent's model,
 * or undefined when the host has none. */
export function searchGroups(results: FactorySearchHit[], t: Translate, locale: string,
  models: readonly ModelPickerSource[] | undefined, now = Date.now()) {
  return FACTORY_SEARCH_TYPES.flatMap(type => {
    const items = results.filter(hit => hit.type === type).map(hit => row(hit, t, now, locale, models));
    return items.length ? [{ key: type, label: t(groups[type]), items: distinguishProjects(items) }] : [];
  });
}
