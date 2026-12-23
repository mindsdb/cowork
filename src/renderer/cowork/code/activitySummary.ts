import i18n, { currentLocale } from '../../lib/i18n';
import type { CodingEvent } from './api';
import type { StepIconName } from '../components/steps/stepIcons';
import type { StepStatus } from '../components/steps/stepStatus';


// Codex runs every command through a login shell. The wrapper is the same on
// every row, so showing it only pushes the part that differs off-screen.
const SHELL_WRAPPER = /^\/bin\/(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/;

// Codex echoes the user's own message back as an item. It is not work.
const IGNORED_ITEM_TYPES = new Set(['userMessage']);

type ActionKind = 'edit' | 'command' | 'read' | 'search' | 'web' | 'list' | 'tool' | 'plan' | 'compact' | 'retry' | 'denied' | 'error';

const ACTION_ORDER: ActionKind[] = ['edit', 'command', 'read', 'search', 'web', 'list', 'tool', 'plan', 'compact', 'retry', 'denied', 'error'];

function t(key: string, values?: Record<string, unknown>): string {
  return i18n.t(key, { ns: 'code', ...values });
}

const ACTION_PHRASE: Record<ActionKind, (count: number) => string> = {
  edit: (count) => t('activity.phrase.edit', { count }),
  command: (count) => t('activity.phrase.command', { count }),
  read: (count) => t('activity.phrase.read', { count }),
  search: (count) => t('activity.phrase.search', { count }),
  web: (count) => t('activity.phrase.web', { count }),
  list: (count) => t('activity.phrase.list', { count }),
  tool: (count) => t('activity.phrase.tool', { count }),
  plan: () => t('activity.phrase.plan'),
  compact: () => t('activity.phrase.compact'),
  retry: (count) => t('activity.phrase.retry', { count }),
  denied: (count) => t('activity.phrase.denied', { count }),
  error: (count) => t('activity.phrase.error', { count }),
};

interface CommandAction {
  type: string;
  command: string;
  name: string;
  path: string;
  query: string;
}


function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}


function commandActions(event: CodingEvent): CommandAction[] {
  const raw = event.data.commandActions;
  if (!Array.isArray(raw)) return [];
  return raw.filter((action): action is Record<string, unknown> => !!action && typeof action === 'object').map((action) => ({
    type: text(action.type),
    command: text(action.command),
    name: text(action.name),
    path: text(action.path),
    query: text(action.query),
  }));
}


// Codex reports each reconnect attempt as an `error` notification with
// `willRetry` set and a message such as "Reconnecting... 1/5". The server
// forwards only the message, so the message is what tells a retry apart.
// Every other error, from Codex or from the server, ended some work.
const RETRY_NOTICE = /\breconnecting(?:\.{3}|…)/i;


export function isRetryNotice(event: CodingEvent): boolean {
  return event.type === 'error' && RETRY_NOTICE.test(event.text.trim());
}


export function isIgnoredActivity(event: CodingEvent): boolean {
  return event.type === 'tool' && IGNORED_ITEM_TYPES.has(text(event.data.type));
}


// Compaction drops earlier context, which explains why the agent may re-read
// files afterwards, so group headlines name it rather than count it as a tool.
export function isCompaction(event: CodingEvent): boolean {
  return event.type === 'tool' && text(event.data.type) === 'contextCompaction';
}


// Codex's own web search. The item carries the query, and an action that
// says whether it searched, opened a page, or looked inside one.
export function isWebSearch(event: CodingEvent): boolean {
  return event.type === 'tool' && text(event.data.type) === 'webSearch';
}


interface WebSearchAction {
  type: string;
  query: string;
  url: string;
  pattern: string;
}


function webSearchAction(event: CodingEvent): WebSearchAction {
  const raw = event.data.action && typeof event.data.action === 'object' ? event.data.action as Record<string, unknown> : {};
  const queries = Array.isArray(raw.queries) ? raw.queries.filter((query): query is string => typeof query === 'string' && !!query.trim()) : [];
  return {
    type: text(raw.type),
    query: (text(event.data.query) || text(raw.query) || queries.join(', ')).trim(),
    url: text(raw.url).trim(),
    pattern: text(raw.pattern).trim(),
  };
}


// "https://www.example.com/docs/" reads as "example.com/docs".
function pageName(url: string): string {
  return url.replace(/^[a-z][a-z\d+.-]*:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
}


function webSearchLabel(event: CodingEvent): StepLabel {
  const action = webSearchAction(event);
  const page = pageName(action.url);
  if (action.type === 'findInPage' && action.pattern) {
    return { icon: 'web', verb: page ? t('activity.step.searchedPageFor', { page }) : t('activity.step.searchedThePageFor'), target: action.pattern };
  }
  if (action.type === 'openPage' || action.type === 'findInPage') return { icon: 'web', verb: t('activity.step.opened'), target: page || t('activity.step.aPage') };
  return action.query
    ? { icon: 'web', verb: t('activity.step.searchedWebFor'), target: action.query }
    : { icon: 'web', verb: t('activity.step.searchedWeb'), target: '' };
}


export function displayCommand(event: CodingEvent): string {
  const actions = commandActions(event);
  if (actions.length === 1 && actions[0].command) return actions[0].command;
  const raw = (text(event.data.command) || event.title).trim();
  const match = raw.match(SHELL_WRAPPER);
  if (!match) return raw;
  return match[1] === '"' ? match[2].replace(/\\(["\\$`])/g, '$1') : match[2];
}


// Codex finishes a refused command or patch like any other, and only its
// status says that nothing ran or was written.
function isDenied(event: CodingEvent): boolean {
  return ['command', 'file_change'].includes(event.type) && event.data.status === 'declined';
}


function actionKinds(event: CodingEvent): ActionKind[] {
  if (isDenied(event)) return ['denied'];
  if (event.type === 'file_change') {
    if (stepFailed(event)) return ['error'];
    const changes = Array.isArray(event.data.changes) ? event.data.changes.length : 0;
    return Array.from({ length: Math.max(1, changes) }, () => 'edit' as const);
  }
  if (isCompaction(event)) return ['compact'];
  if (isWebSearch(event)) return ['web'];
  if (event.type === 'tool') return ['tool'];
  if (event.type === 'error') return [isRetryNotice(event) ? 'retry' : 'error'];
  if (isPlanUpdate(event)) return ['plan'];
  if (event.type !== 'command') return [];
  const actions = commandActions(event);
  if (!actions.length || actions.some((action) => !['read', 'search', 'listFiles'].includes(action.type))) return ['command'];
  return actions.map((action) => (action.type === 'read' ? 'read' : action.type === 'search' ? 'search' : 'list'));
}


// Streamed fragments of one item can be split by other events, so the same
// command may appear as separate `started` and `completed` entries. Count
// each item once, by its latest state.
function latestPerItem(events: CodingEvent[]): CodingEvent[] {
  const byItem = new Map<string, CodingEvent>();
  for (const event of events) {
    if (isIgnoredActivity(event)) continue;
    byItem.set(event.item_id || `seq-${event.seq}`, event);
  }
  return [...byItem.values()];
}


function sentence(phrases: string[]): string {
  const joined = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(phrases);
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}


export function activityHeadline(events: CodingEvent[]): string {
  const counts = new Map<ActionKind, number>();
  // The live status line already names the action in progress, so the
  // headline only counts what has finished.
  const finished = latestPerItem(events).filter((event) => !isLive(event) && actionKinds(event).length);
  for (const event of finished) {
    for (const kind of actionKinds(event)) counts.set(kind, (counts.get(kind) || 0) + 1);
  }
  // One action reads better by name than as a count, e.g. "Read api.ts".
  if (finished.length === 1 && actionKinds(finished[0]).length === 1 && !isRetryNotice(finished[0])) {
    const step = stepLabel(finished[0]);
    return [step.verb, step.target].filter(Boolean).join(' ');
  }
  const phrases = ACTION_ORDER.filter((kind) => counts.get(kind)).map((kind) => ACTION_PHRASE[kind](counts.get(kind) || 0));
  if (phrases.length) return sentence(phrases);
  if (events.some((event) => event.type === 'approval' && event.phase === 'pending')) return t('activity.askedForApproval');
  return events.some((event) => event.type === 'reasoning') ? t('activity.thoughtItThrough') : t('activity.agentActivity');
}


// A plan update always arrives as progress, but each one is complete.
function isLive(event: CodingEvent): boolean {
  return !isPlanUpdate(event) && (event.phase === 'started' || event.phase === 'progress');
}


const STATUS_MAX_LENGTH = 80;


function firstSentence(value: string): string {
  const sentence = value.trim().split(/(?<=[.!?])\s|\n/)[0]?.trim() || '';
  return sentence.length > STATUS_MAX_LENGTH ? `${sentence.slice(0, STATUS_MAX_LENGTH - 1).trimEnd()}…` : sentence;
}


// A summary streams in as text deltas, or arrives whole on the finished
// reasoning item, depending on the model.
export function reasoningSummary(event: CodingEvent): string {
  if (event.text) return event.text;
  const summary = event.data.summary;
  if (!Array.isArray(summary)) return '';
  return summary
    .map((part) => (typeof part === 'string' ? part : part && typeof part === 'object' ? text((part as Record<string, unknown>).text) : ''))
    .join('\n');
}


// GPT summaries open with a bold heading such as "**Checking the docs**", and
// Codex uses that heading as its status line. Claude's summaries are plain
// prose, so they fall back to their first sentence.
export function reasoningHeading(event: CodingEvent): string {
  const summary = reasoningSummary(event).trim();
  const heading = summary.match(/\*\*([^*\n]+)\*\*/);
  if (heading) return heading[1].trim();
  return firstSentence(summary);
}


function presentTense(event: CodingEvent): string {
  if (event.type === 'file_change') {
    const path = text(event.data.path) || event.title;
    return path ? t('activity.live.editingFile', { name: path.split(/[\\/]/).at(-1) }) : t('activity.live.editingFiles');
  }
  if (isCompaction(event)) return t('activity.live.compacting');
  if (isWebSearch(event)) {
    const { query } = webSearchAction(event);
    return query ? t('activity.live.searchingWebFor', { query }) : t('activity.live.searchingWeb');
  }
  if (event.type === 'tool' && text(event.data.tool)) return t('activity.live.calling', { tool: text(event.data.tool) });
  if (event.type === 'tool') return event.title ? t('activity.live.using', { tool: event.title }) : t('activity.live.usingTool');
  const actions = commandActions(event);
  const [first] = actions;
  if (actions.length === 1 && first.type === 'read') return t('activity.live.reading', { name: first.name || first.path.split(/[\\/]/).at(-1) || t('activity.aFile') });
  if (actions.length === 1 && first.type === 'search') return first.query ? t('activity.live.searchingFor', { query: first.query }) : t('activity.live.searching');
  if (actions.length === 1 && first.type === 'listFiles') return t('activity.live.listing');
  return t('activity.live.running', { command: displayCommand(event) });
}


export function liveStatusLabel(events: CodingEvent[]): string {
  // Codex reports each reconnect attempt, e.g. "Reconnecting... 1/2". Any
  // other error is a finished step, so the line names what is still running.
  const latest = events.at(-1);
  if (latest && isRetryNotice(latest)) return latest.text.trim().replace(/\.\.\./g, '…');
  const current = latestPerItem(events);
  for (let index = current.length - 1; index >= 0; index -= 1) {
    const event = current[index];
    if (isLive(event) && ['command', 'tool', 'file_change'].includes(event.type)) return presentTense(event);
  }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].type !== 'reasoning') continue;
    const heading = reasoningHeading(events[index]);
    if (heading) return heading;
  }
  return t('activity.live.thinking');
}


function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}


export interface StepLabel {
  icon: StepIconName;
  verb: string;
  target: string;
}


// One finished step in the past tense, e.g. "Read validation.ts" or
// "Ran npm test". The verb and target are styled apart.
export function stepLabel(event: CodingEvent): StepLabel {
  if (event.type === 'file_change') {
    const changes = fileChanges(event);
    if (changes.length === 1) return { icon: 'edit', ...changeLabel(changes[0]) };
    return { icon: 'edit', verb: changeVerb(changes[0].outcome, 'update'), target: t('activity.step.files', { count: changes.length }) };
  }
  if (isPlanUpdate(event)) {
    const steps = planSteps(event);
    const done = steps.filter((step) => step.status === 'completed').length;
    return { icon: 'plan', verb: t('activity.step.updatedPlan'), target: steps.length ? t('activity.step.planProgress', { done, total: steps.length }) : '' };
  }
  if (event.type === 'reasoning') return { icon: 'thought', verb: '', target: reasoningHeading(event) || t('activity.thoughtItThrough') };
  if (isRetryNotice(event)) {
    const attempt = event.text.match(/\d+\/\d+/)?.[0];
    return { icon: 'retry', verb: t('activity.step.retried'), target: attempt ? t('activity.step.retryTargetAttempt', { attempt }) : t('activity.step.retryTarget') };
  }
  if (event.type === 'error') return { icon: 'error', verb: errorTitle(event), target: '' };
  if (event.type === 'approval') return { icon: 'approval', verb: t('activity.step.askedToRun'), target: displayCommand({ ...event, data: { command: event.text } }) || event.title };
  if (isCompaction(event)) return { icon: 'compact', verb: t('activity.step.compacted'), target: '' };
  if (isWebSearch(event)) return webSearchLabel(event);
  if (event.type === 'tool') {
    if (text(event.data.type) === 'imageView') return { icon: 'image', verb: t('activity.step.viewed'), target: basename(event.title) || t('activity.step.anImage') };
    const tool = text(event.data.tool);
    const server = text(event.data.server);
    if (tool) return { icon: 'tool', verb: t('activity.step.called'), target: server ? `${server} · ${tool}` : tool };
    return { icon: 'tool', verb: t('activity.step.used'), target: event.title || t('activity.step.aTool') };
  }
  if (isDenied(event)) return { icon: 'command', verb: t('activity.step.denied'), target: displayCommand(event) };
  const actions = commandActions(event);
  const [first] = actions;
  if (actions.length === 1 && first.type === 'read') return { icon: 'read', verb: t('activity.step.read'), target: first.name || basename(first.path) || displayCommand(event) };
  if (actions.length === 1 && first.type === 'search') return { icon: 'search', verb: first.query ? t('activity.step.searchedFor') : t('activity.step.searched'), target: first.query };
  if (actions.length === 1 && first.type === 'listFiles') return { icon: 'list', verb: t('activity.step.listed'), target: first.path || t('activity.step.filesWord') };
  return { icon: 'command', verb: t('activity.step.ran'), target: displayCommand(event) };
}


// Server errors carry a specific title, such as "Task did not start". Codex
// errors all arrive as "Agent error", so their message says more.
const GENERIC_ERROR_TITLE = 'Agent error';


export function errorTitle(event: CodingEvent): string {
  const title = event.title.trim();
  const label = (title && title !== GENERIC_ERROR_TITLE ? title : firstSentence(event.text)) || title || t('activity.step.somethingWentWrong');
  return label.charAt(0).toUpperCase() + label.slice(1);
}


export function commandOutput(event: CodingEvent): string {
  return (text(event.data.aggregatedOutput) || event.text).replace(/\n+$/, '');
}


export function exitCode(event: CodingEvent): number | null {
  return typeof event.data.exitCode === 'number' ? event.data.exitCode : null;
}


export function stepFailed(event: CodingEvent): boolean {
  if (event.type === 'error') return !isRetryNotice(event);
  if (event.type === 'file_change' && event.data.status === 'failed') return true;
  const code = exitCode(event);
  return event.phase === 'failed' || (code !== null && code !== 0);
}


// Code Mode's rows on the shared step status vocabulary. A row is never
// `running`: the live status line names the work in progress, and
// activityRows leaves live commands and tools out.
export function codeStepStatus(event: CodingEvent): StepStatus {
  return stepFailed(event) ? 'failed' : 'done';
}


export interface FileChange {
  path: string;
  kind: 'add' | 'update' | 'delete';
  outcome: 'done' | 'denied' | 'failed';
  patch: string;
  additions: number;
  deletions: number;
}


// Only lines inside a hunk are changes. An added `++counter` reads as
// `+++counter`, so matching the `+++`/`---` file headers by prefix would
// drop it.
function lineCounts(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) inHunk = false;
    else if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('+')) additions += 1;
    else if (inHunk && line.startsWith('-')) deletions += 1;
  }
  return { additions, deletions };
}


// Codex sends an update as a unified diff, but an added or deleted file as
// its whole content. Both are turned into a patch the diff view can read.
function asPatch(kind: FileChange['kind'], diff: string): string {
  if (kind === 'update' || !diff) return diff;
  const lines = diff.replace(/\n$/, '').split('\n');
  const sign = kind === 'add' ? '+' : '-';
  const header = kind === 'add' ? `@@ -0,0 +1,${lines.length} @@` : `@@ -1,${lines.length} +0,0 @@`;
  return [header, ...lines.map((line) => `${sign}${line}`)].join('\n');
}


export function fileChanges(event: CodingEvent): FileChange[] {
  const raw = Array.isArray(event.data.changes) ? event.data.changes : [];
  const outcome: FileChange['outcome'] = isDenied(event) ? 'denied' : stepFailed(event) ? 'failed' : 'done';
  const changes = raw
    .filter((change): change is Record<string, unknown> => !!change && typeof change === 'object')
    .map((change) => {
      const rawKind = change.kind && typeof change.kind === 'object' ? text((change.kind as Record<string, unknown>).type) : text(change.kind);
      const kind: FileChange['kind'] = rawKind === 'add' || rawKind === 'delete' ? rawKind : 'update';
      const patch = asPatch(kind, text(change.diff));
      return { path: text(change.path), kind, outcome, patch, ...lineCounts(patch) };
    });
  if (changes.length) return changes;
  const path = text(event.data.path) || event.text || event.title;
  return [{ path, kind: 'update', outcome, patch: '', additions: 0, deletions: 0 }];
}


function changeVerb(outcome: FileChange['outcome'], kind: FileChange['kind']): string {
  if (outcome === 'denied') return t('activity.step.deniedChange');
  if (outcome === 'failed') return t('activity.step.failedChange');
  return kind === 'add' ? t('activity.step.created') : kind === 'delete' ? t('activity.step.deleted') : t('activity.step.edited');
}


export function changeLabel(change: FileChange): { verb: string; target: string } {
  return { verb: changeVerb(change.outcome, change.kind), target: basename(change.path) || t('activity.aFile') };
}


export interface TurnFileDiff {
  path: string;
  additions: number;
  deletions: number;
}


// Codex keeps one cumulative diff for the turn and resends it as it grows,
// so the latest copy lists every file the turn changed.
export function turnDiffFiles(diff: string): TurnFileDiff[] {
  return diff.split(/^(?=diff --git )/m).filter((section) => section.startsWith('diff --git ')).map((section) => {
    const target = section.match(/^\+\+\+ (?:b\/)?(.+)$/m)?.[1];
    const source = section.match(/^--- (?:a\/)?(.+)$/m)?.[1];
    const header = section.match(/^diff --git a\/(.+?) b\/(.+)$/m)?.[2];
    const path = (target && target !== '/dev/null' ? target : source && source !== '/dev/null' ? source : header) || '';
    return { path, ...lineCounts(section) };
  });
}


export interface PlanStep {
  step: string;
  status: 'completed' | 'in_progress' | 'pending';
}


// Codex keeps a checklist for the turn and resends all of it whenever a step
// moves. A proposed plan from plan mode streams as text instead.
export function isPlanUpdate(event: CodingEvent): boolean {
  return event.type === 'plan' && Array.isArray(event.data.plan);
}


export function planSteps(event: CodingEvent): PlanStep[] {
  const raw = Array.isArray(event.data.plan) ? event.data.plan : [];
  return raw.map((item) => {
    const step = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const status = text(step.status);
    return {
      step: text(step.step) || t('activity.planStep'),
      status: status === 'completed'
        ? 'completed'
        : status === 'inProgress' || status === 'in_progress' || status === 'running' ? 'in_progress' : 'pending',
    };
  });
}


// "Step 2 of 4" for the step being worked on, or the next one to start.
export function planPosition(event: CodingEvent | undefined): string {
  const steps = event ? planSteps(event) : [];
  const current = steps.findIndex((step) => step.status === 'in_progress');
  const index = current >= 0 ? current : steps.findIndex((step) => step.status === 'pending');
  return index >= 0 ? t('activity.stepPosition', { step: index + 1, total: steps.length }) : '';
}
