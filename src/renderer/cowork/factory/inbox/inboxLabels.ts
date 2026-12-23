/*
 * The words an Inbox row and a work item's page show for an entry: its agent
 * and step, how long it has been where it is, and the names of its fields'
 * values. Each takes the `factoryInbox` translator, so every string passes
 * through the locale catalogs.
 */
import i18n, { currentLocale, formatList } from '../../../lib/i18n';
import type { FlowAgent, InboxNewLineCode, InboxNewLineParams } from '../../../../shared/factory-contract';
import { ruleItemsPhrase } from '../asks/ruleItemCounts';
import { flowFor } from '../flow';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { catalogModelName, modelName } from '../agent/agentPage';
import { harnessName } from '../harness/harnessName';
import type { PartTimeKind } from '../parts/PartTime';
import { host } from '../../../platform/host';
import { displayFolder } from '../../terminal/userTerminalLabels';
import type { InboxAgent, InboxEntry, NewLine } from './inboxModel';
import type { PartsCount, ProgressSegment } from './progress';

export type Translate = (key: string, vars?: Record<string, unknown>) => string;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/* "2 min", "3 h" or "4 d" since `since`. */
export function duration(t: Translate, since: string, now: number): string {
  const elapsed = Math.max(0, now - Date.parse(since));
  if (elapsed < HOUR) return t('time.minutes', { count: Math.max(1, Math.floor(elapsed / MINUTE)) });
  if (elapsed < DAY) return t('time.hours', { count: Math.floor(elapsed / HOUR) });
  return t('time.days', { count: Math.floor(elapsed / DAY) });
}

/* "42 min", "2 h" or "2 h 5 min" for a span of `seconds`, such as an agent's
   working time. */
export function hoursAndMinutes(t: Translate, seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return t('time.minutes', { count: minutes });
  return minutes % 60 === 0 ? t('time.hours', { count: hours }) : t('time.hoursMinutes', { hours, minutes: minutes % 60 });
}

/* One Intl.DateTimeFormat per locale and set of options, since a list of
   thousands of rows writes a date or two for each row it draws, and
   toLocaleString builds a new formatter on every call. Each formatter writes
   UTC, and each time is moved by the user's clock's offset at that time, so
   the words follow the clock's zone even after it changes, as on a trip. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatDate(when: Date, locale: string, options: Intl.DateTimeFormatOptions): string {
  // An unparsed time reads "Invalid Date", as toLocaleString writes it, where format() throws.
  if (Number.isNaN(when.getTime())) return String(when);
  const key = locale + JSON.stringify(options);
  let format = formatters.get(key);
  if (!format) formatters.set(key, format = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }));
  return format.format(new Date(when.getTime() - when.getTimezoneOffset() * MINUTE));
}

/* The clock time alone, on the user's clock: "9:41 PM". */
export function clockTime(at: string, locale: string): string {
  return formatDate(new Date(at), locale, { hour: 'numeric', minute: '2-digit' });
}

/* When something happened, as every Factory date reads, seen from Tue Dec
   15, 2026: "today, 9:02 PM" on the same calendar day, "Sat, Dec 12" one to
   six calendar days back, else "Dec 5". Another year adds the year: "Dec 5,
   2025", or "Wed, Dec 30, 2026" seen from Sat Jan 2, 2027. A time on a later
   day than now, as a skewed clock writes, reads "Dec 16", never a weekday.
   The days are calendar days on the user's clock, as daysUntil counts them.
   Intl writes the words in `locale`, and "today, …" comes from the
   factoryInbox catalog in `locale`, which reads English until that locale's
   catalog has loaded. */
export function dayLabel(at: string, now: number, locale: string): string {
  const when = new Date(at);
  const daysBack = -daysUntil(calendarDate(when.getTime()), now);
  if (daysBack === 0) return i18n.t('time.todayAt', { ns: 'factoryInbox', lng: locale, time: clockTime(at, locale) });
  const otherYear = when.getFullYear() !== new Date(now).getFullYear();
  const date: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', ...(otherYear && { year: 'numeric' }) };
  if (daysBack >= 1 && daysBack <= 6) return formatDate(when, locale, { weekday: 'short', ...date });
  return formatDate(when, locale, date);
}

/* A past time in the work item's answers column, which is 64px wide:
   the clock time alone on the same calendar day, "10:52 AM", the weekday
   alone within the week, "Mon", else the date, "Nov 30". */
export function answerTimeLabel(at: string, now: number, locale: string): string {
  const when = new Date(at);
  const daysBack = -daysUntil(calendarDate(when.getTime()), now);
  if (daysBack === 0) return clockTime(at, locale);
  if (daysBack >= 1 && daysBack <= 6) return formatDate(when, locale, { weekday: 'short' });
  return formatDate(when, locale, { month: 'short', day: 'numeric', ...(when.getFullYear() !== new Date(now).getFullYear() && { year: '2-digit' }) });
}

/* When a step finished, as the stage row and Chat's step heads read it:
   the clock time alone on the same calendar day, "10:18 AM", else as
   dayLabel reads it, "Sat, Dec 12". */
export function stepTimeLabel(at: string, now: number, locale: string): string {
  return daysUntil(calendarDate(new Date(at).getTime()), now) === 0 ? clockTime(at, locale) : dayLabel(at, now, locale);
}

/* The full date and time, for a time's hover: "Saturday, December 12, 2026
   at 9:02 PM". A time that doesn't parse reads "Invalid Date" rather than
   throwing, as Intl.DateTimeFormat's format() would. */
export function dateTitle(at: string, locale: string): string {
  return formatDate(new Date(at), locale, { dateStyle: 'full', timeStyle: 'short' });
}

/* The full date alone, for a day heading's hover: "Saturday, December 12,
   2026". */
export function dayTitle(at: string, locale: string): string {
  return formatDate(new Date(at), locale, { dateStyle: 'full' });
}

/* A day heading on the user's clock, which always names the weekday: "Mon,
   Dec 14", however many days back, and "Wed, Dec 30, 2026" in another year
   than now's. The caller words today ("Today"). */
export function dayHeading(at: string, now: number, locale: string): string {
  const when = new Date(at);
  const otherYear = when.getFullYear() !== new Date(now).getFullYear();
  return formatDate(when, locale, { weekday: 'short', month: 'short', day: 'numeric', ...(otherYear && { year: 'numeric' }) });
}

/* Whether an agent waits on something other than the user: an idle one that
   waits outside Cowork, as for CI, or one at a usage limit, which does
   nothing until the limit resets. Both read "Waiting". */
export function waitsElsewhere(agent: Pick<InboxAgent, 'state' | 'group'>): boolean {
  return agent.group !== 'needs_you' && (agent.state === 'waiting_outside' || agent.state === 'limit_reached');
}

/* The local calendar date of `now`, as a due date is written: "2026-12-04". */
export function calendarDate(now: number): string {
  const day = new Date(now);
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
}

/* The whole calendar days from today to `due` ("2026-12-04"), on the user's
   clock: 0 today, negative once it has passed. They are counted in UTC so a
   clock change between the two days can't shift the count. */
export function daysUntil(due: string, now: number): number {
  const [year, month, day] = due.split('-').map(Number);
  const [nowYear, nowMonth, nowDay] = calendarDate(now).split('-').map(Number);
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(nowYear, nowMonth - 1, nowDay)) / DAY);
}

/* A due date ("2026-12-04") looking forward: "today", the weekday within the
   next six days, else the month and day. A past date reads its month and day. */
export function dueDayLabel(t: Translate, due: string, now: number, locale: string): string {
  const [year, month, day] = due.split('-').map(Number);
  const daysAhead = daysUntil(due, now);
  if (daysAhead === 0) return t('row.dueToday');
  const date = new Date(year, month - 1, day);
  if (daysAhead > 0 && daysAhead <= 6) return date.toLocaleDateString(locale, { weekday: 'short' });
  return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

/* "2 rules to review", "1 lesson to review" or "2 rules and 1 fact to review"; null with nothing to review. */
export function reviewCountLabel(t: Translate, entry: Pick<InboxEntry, 'reviewCounts'>): string | null {
  const items = ruleItemsPhrase(t, entry.reviewCounts, currentLocale());
  return items && t('rules.countItems', { items });
}

/* A step an agent reported that the catalog doesn't name yet, as words:
   "find_cause" reads "Find cause". */
export function stepWords(step: string): string {
  return step.charAt(0).toUpperCase() + step.slice(1).replaceAll('_', ' ');
}

/* "Build · Plan" from the work item's flow_step and agent_step, or null
   when it has neither. A work item done on the last step of its kind's flow
   reads "Review · Signed off", whatever step it reported last. One the user
   marked done on an earlier step, or before Start work picked its kind,
   keeps the step its agent reported last, since nobody signed that agent
   off. A step named as its agent is, as Answer's one step is, reads once:
   "Answer". */
export function stepLabel(t: Translate, entry: InboxEntry): string | null {
  const { agent, step } = entry.progress;
  const { state, work_kind: kind } = entry.item;
  const signedOff = state === 'done' && agent !== null && kind !== null && flowFor(kind).at(-1) === agent;
  const stepText = signedOff ? t('progress.signedOff')
    : step && step !== agent ? entry.progress.label ?? t('steps.' + step, { defaultValue: stepWords(step) }) : null;
  const shown = [agent && t('agents.' + agent), stepText].filter((part): part is string => Boolean(part));
  return shown.length ? shown.join(' · ') : null;
}

/* Build's parts count: "1 of 3 parts done", or "1 failed" in place of the
   count while a part has failed. The side bar's label, the stage row and the
   Steps card all word it here. */
export function partsCountWords(t: Translate, parts: PartsCount): string {
  return parts.failed > 0
    ? t('progress.partsFailed', { count: parts.failed })
    : t('fields.partsDone', { done: parts.done, total: parts.total });
}

/* A row's label: the agent and its step, then Build's parts count
   (partsCountWords), as "Build · Code · 1 of 3 parts done". */
export function progressLabel(t: Translate, entry: InboxEntry): string | null {
  const { parts } = entry.progress;
  return [stepLabel(t, entry), parts && partsCountWords(t, parts)].filter(Boolean).join(' · ') || null;
}

/* The bar's name for screen readers and its tooltip, in the shared states'
   words: "Start work done, Build waits on you, Review next". */
export function barLabel(t: Translate, segments: readonly ProgressSegment[]): string {
  return formatList(segments.map(segment => t('progress.segment.' + segment.state, { agent: t('agents.' + segment.agent) })));
}

/* A work item's time in words, as its page shows it: "waiting 2 min" on an
   open ask, "waiting in its terminal 3 min" on a wait in a terminal with no
   open ask, "running 31 min", "Idle since Sat, Dec 12" or "added Dec 5"
   (dayLabel). The side bar row draws its time with sideBarTimePart instead. */
export function sideBarTime(t: Translate, entry: InboxEntry, now: number, locale: string): string | null {
  switch (entry.standing) {
    case 'needs_you': return t(entry.asks.length ? 'row.waiting' : 'row.waitingInTerminal', { time: duration(t, entry.since, now) });
    case 'in_progress': return t('row.running', { time: duration(t, entry.since, now) });
    case 'idle': return t('row.idleSince', { day: dayLabel(entry.since, now, locale) });
    case 'todos': return t('row.added', { day: dayLabel(entry.since, now, locale) });
    default: return null;
  }
}

/** A side bar row's time: a part's kind and value, or, for a to-do, which no part's kind fits, its words. Either carries its hover's full date and time. */
export type SideBarTime = { kind: PartTimeKind; value: string; title: string } | { words: string; title: string };

/* The side bar row's time as PartTime draws it: "4 h" waiting, a wait in a
   terminal included, "12 min" running, "Sat, Dec 12" idle. A to-do keeps
   "added Sat, Dec 12". Its hover is the full date and time the entry
   entered its standing (dateTitle). */
export function sideBarTimePart(t: Translate, entry: InboxEntry, now: number, locale: string): SideBarTime | null {
  const title = dateTitle(entry.since, locale);
  switch (entry.standing) {
    case 'needs_you': return { kind: 'waiting', value: duration(t, entry.since, now), title };
    case 'in_progress': return { kind: 'running', value: duration(t, entry.since, now), title };
    case 'idle': return { kind: 'idle', value: dayLabel(entry.since, now, locale), title };
    case 'todos': return { words: t('row.added', { day: dayLabel(entry.since, now, locale) }), title };
    default: return null;
  }
}

export function retainedLabel(t: Translate, entry: InboxEntry): string | null {
  const count = entry.retained.length;
  return count ? t(entry.item.state === 'done' ? 'lifecycle.closedRunning' : 'lifecycle.droppedRunning', { count }) : null;
}

/* What a closed entry says of how it closed: its agents still running
   (retainedLabel), or "Done · marked done" for a to-do that Mark done
   ended, which ran no Close checks. Null for anything else. */
export function closedLabel(t: Translate, entry: InboxEntry): string | null {
  const { item } = entry;
  const markedDone = item.item_type === 'todo' && item.state === 'done' && item.closed_reason === 'done';
  return retainedLabel(t, entry) ?? (markedDone ? t('state.markedDone') : null);
}

/* The Work items row's state: "Needs you · 2 min", for an open ask or a wait
   in a terminal alike, "In progress · 49 min", "Idle since Sat, Dec 12",
   "added today, 9:02 PM", "Done", "Done · marked done", "Dropped" or
   "Combined". */
export function stateLabel(t: Translate, entry: InboxEntry, now: number, locale: string): string {
  const closed = closedLabel(t, entry);
  if (closed) return closed;
  switch (entry.standing) {
    case 'needs_you': return t('state.needsYouFor', { time: duration(t, entry.since, now) });
    case 'in_progress': return t('state.inProgressFor', { time: duration(t, entry.since, now) });
    case 'idle': return t('row.idleSince', { day: dayLabel(entry.since, now, locale) });
    case 'todos': return t('row.added', { day: dayLabel(entry.since, now, locale) });
    default: return t('state.' + entry.standing);
  }
}

/* The values a line can lack, which its text then names another way. */
type NamedValue = 'agent' | 'other_agent' | 'target' | 'summary' | 'checks' | 'folder' | 'inside';

/* The lines whose text names a value the event may lack, with the value and
   the line that reads in its place: a permission ask with no target reads
   "Build asks for permission". A line that names an agent in mid-sentence
   reads in its own words without it, since "An agent" starts a sentence. */
const UNNAMED: Partial<Record<InboxNewLineCode, { needs: NamedValue; key: string }>> = {
  'trust_pending': { needs: 'agent', key: 'unnamed.trustPending' },
  'setup_pending': { needs: 'agent', key: 'unnamed.setupPending' },
  'mail.loop_stopped': { needs: 'other_agent', key: 'unnamed.loopStopped' },
  'ask.permission.command': { needs: 'target', key: 'unnamed.permission' },
  'ask.permission.file_write': { needs: 'target', key: 'unnamed.permission' },
  'ask.permission.network': { needs: 'target', key: 'unnamed.permission' },
  'ask.permission.tool': { needs: 'target', key: 'unnamed.permission' },
  'ask.reaches_people': { needs: 'target', key: 'unnamed.reachesPeople' },
  'ask.draft_pr': { needs: 'target', key: 'unnamed.reachesPeople' },
  'ask.linear_sub_issues': { needs: 'target', key: 'unnamed.reachesPeople' },
  'ask.linear_update': { needs: 'target', key: 'unnamed.reachesPeople' },
  'report.findings': { needs: 'summary', key: 'unnamed.findings' },
  'report.plan': { needs: 'summary', key: 'unnamed.plan' },
  'report.answer': { needs: 'summary', key: 'unnamed.answer' },
  'ci.failing': { needs: 'checks', key: 'unnamed.ciFailing' },
};

/* The lines that read wrong without their value, such as "PR # merged". The
   sidecar always sends it; a line that comes without it shows the dot alone. */
const REQUIRED: Partial<Record<InboxNewLineCode, 'number' | 'part' | 'count'>> = {
  'pr.opened': 'number', 'pr.merged': 'number', 'pr.closed': 'number',
  'part.done': 'part', 'part.failed': 'part',
  'mail.stopped': 'count', 'mail.loop_stopped': 'count', 'mail.permission_class': 'count',
};

function names(params: InboxNewLineParams, value: NamedValue): boolean {
  const named = params[value];
  return typeof named === 'string' ? named.trim() !== '' : Boolean(named?.length);
}

/* A Claude Code agent's trust_pending line that names the folder it waits
   to trust as the agent's row does (trustWaitLine in
   ../agents/agentsLabels.ts): by its name, "Build waits to trust
   mindsdb/anton", or by its path where the sidecar sends one, for a folder
   the Project's trust question can't answer, with the repository it sits
   inside, "Build waits to trust ~/code/cowork/docs, inside mindsdb/cowork".
   "and 2 more folders" follows when the sidecar counts more. Without a
   folder it reads as before. */
function trustPendingLine(params: InboxNewLineParams): { key: string; target: string | undefined } | null {
  if (!names(params, 'target') && !names(params, 'folder')) return null;
  const key = (params.count ? 'trustPendingFolders' : 'trustPendingFolder') + (names(params, 'inside') ? 'Inside' : '');
  return { key, target: params.folder ? displayFolder(params.folder, host.homeDir) : params.target };
}

/* A New row's one line on what changed, such as "Build asks to run npm
   test" or "PR #812 merged", or null for a code this build doesn't know or
   a line that lacks its value.
   An agent reads as its flow agent's label, or "An agent" when the event
   named none. The failing checks read as the locale's list. */
export function newLineText(t: Translate, line: NewLine): string | null {
  const { code, params } = line;
  const required = code === null ? undefined : REQUIRED[code];
  if (code === null || (required && params[required] === undefined)) return null;
  const unnamed = UNNAMED[code];
  const trust = code === 'trust_pending' ? trustPendingLine(params) : null;
  const key = trust ? trust.key : unnamed && !names(params, unnamed.needs) ? unnamed.key : code;
  const agentName = (agent: FlowAgent | undefined) => (agent ? t('agents.' + agent) : t('workItemPage.activity.anAgent'));
  return t('newLine.' + key, {
    ...params, agent: agentName(params.agent), other_agent: agentName(params.other_agent),
    checks: params.checks && formatList(params.checks), ...(trust && { target: trust.target }),
  });
}

/* When a reminder comes due, as the Remind me later menu names its times:
   "Today, 6 PM", "Tomorrow, 9 AM", else the day and time, "Mon, Dec 7,
   9 AM". The minutes show only when the time isn't on the hour. */
export function remindedWhen(t: Translate, until: string, now: number, locale: string): string {
  const at = new Date(until);
  const clock: Intl.DateTimeFormatOptions = { hour: 'numeric', ...(at.getMinutes() !== 0 && { minute: '2-digit' }) };
  const days = daysUntil(calendarDate(at.getTime()), now);
  if (days === 0) return t('reminder.today', { time: at.toLocaleTimeString(locale, clock) });
  if (days === 1) return t('reminder.tomorrow', { time: at.toLocaleTimeString(locale, clock) });
  return at.toLocaleString(locale, { weekday: 'short', month: 'short', day: 'numeric', ...clock });
}

/* Urgent, High, Medium or Low; null for No priority. */
export function priorityLabel(t: Translate, priority: number): string | null {
  return priority === 0 ? null : t('priority.' + priority);
}

/* The product name Anton, which stays as it is in every language. */
export const ANTON_NAME = 'Anton';

/* "Anton · Sonnet 5.5": an Anton agent's harness and its chat's model, as the
   Agents board names an Anton row. The model reads as Cowork's composer names
   it (catalogModelName, from `models`, the composer's catalog). The line names
   no effort, though the chat may have picked one. A chat reset to Model
   Router holds no model, and the line names none. */
function antonPicks(model: string | null | undefined, models: readonly ModelPickerSource[] | undefined): string {
  return [ANTON_NAME, model ? catalogModelName(model, models) : null].filter(Boolean).join(' · ');
}

/* An agent's harness and model ids, and the names its caller gives the
   harness and the effort. */
export interface AgentPicks {
  harness: string | null | undefined;
  model: string | null | undefined;
  harnessName: string | null;
  effortName: string | null;
}

/* The harness, model and effort parts of an agent's line, in that order:
   "Claude · MindsHub", "Opus 5.5", "High". An Anton agent's one part is
   antonPicks, "Anton · Sonnet 5.5", which names no effort. */
export function pickParts({ harness, model, harnessName, effortName }: AgentPicks,
  models: readonly ModelPickerSource[] | undefined): (string | null)[] {
  if (harness === 'anton') return [antonPicks(model, models)];
  return [harnessName, model ? modelName(model) : null, effortName];
}

/* "Build · Claude · MindsHub · Opus 5.5 · High · Working". The harness and the
   effort use the names the harness menu and the model picker show; the model
   reads as the Agents row names it. An Anton agent's line reads "answer-3f9a1c2e ·
   Anton · Sonnet 5.5 · Idle" (pickParts). */
export function agentLine(t: Translate, agent: InboxAgent, models: readonly ModelPickerSource[] | undefined): string {
  const harness = harnessName(t, agent.harness, agent.pick?.launch_mode);
  const effort = agent.pick?.effort ? t('effort.levels.' + agent.pick.effort, { ns: 'models', defaultValue: agent.pick.effort }) : null;
  const picks = pickParts({ harness: agent.harness, model: agent.pick?.model, harnessName: harness, effortName: effort }, models);
  const parts = [agent.name, ...picks,
    agent.pick?.ultracode ? t('fields.ultracode') : null,
    agent.state ? t('agentStates.' + agent.state) : null];
  return parts.filter(Boolean).join(' · ');
}
