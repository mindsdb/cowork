// Schedule a new task, or edit one: the same modal for both; pass `task` to
// edit.
//
// Layout: the name, what to do (the prompt), then when, read back as a
// sentence with the next few runs, then the project and model side by side.
// Pausing lives on the task's page and row, not here. Where the person has
// connected Microsoft Teams (Bot), it can also send each result to Teams.
//
// "When" is one line of compact controls sized to their values (how often,
// the days or date when that needs them, the time, the zone), the way
// calendar and scheduler forms read: "Every week · M T W T F S S · at 9:00 AM"
// or "Every month · First · Monday · at 9:00 AM".

import { useEffect, useMemo, useRef, useState } from 'react';
import { Toggle } from '@base-ui/react/toggle';
import { projectLabel } from '../../lib/projectLabel';
import { Modal, ModalHeader, ModalBody, ModalFooter } from '../ui/Modal';
import { Alert, Button, Checkbox, Field, Select, Input, Textarea, Tooltip } from '../ui';
import { connectionMuteKey } from '../../lib/connectionMutes';
import { listedConnectionIdentity } from '../../lib/connectionIdentity';
import { ConnectionLabel, ConnectionLogo } from '../connector/ConnectionCard';
import { matchesScheduleExclusion, scheduleConnectionExclusions, toggleScheduleExclusion } from '../../lib/scheduleConnectionExclusions';
import { fetchTeamsBotConnection } from '../../api';
import { missedRunLabel, missedRunText } from '../../lib/scheduleCopy';
import {
  INTERVAL_MINUTES, MONTH_WEEKS, defaultWhen, describeWhen, deviceZone, formatRun, nextRuns, recurrenceFromWhen,
  timeZoneLabel, usableZone, weekdayInitial, weekdayName, whenFromDate, zoneChoices,
} from '../../lib/scheduleWhen';
import Ico from '../Icons';
import ModelSelect from '../ModelSelect.jsx';
import { buildModelPickerOptions, offeredModels, withModelPickerFallback } from '../../lib/modelPickerOptions';
import { modelPickerMode } from '../../../lib/modelPicker';
import { PLATFORM_UI } from '../../../lib/deployment';
import { productName } from '../../../lib/deploymentBrand';
import { host } from '../../../platform/host';
import { askToNotify } from '../../hooks/useAutoPauseNotifications';
import { useTranslation } from '../../../lib/i18n';
import ProjectPlaceIcon from '../cloud/ProjectPlaceIcon';
import LocationChoice, { LOCATION } from '../cloud/LocationChoice';
import { CLOUD_STATE } from '../../lib/cloudErrors';
import { showsCloud } from '../../lib/cloudAvailability';
import { isCloudItem } from '../../lib/cloudItems';

const FONT_BODY = 'var(--font-body)';

// Set once the Teams connection route answers 404: an install without the
// Teams bot, which then isn't asked again this session.
let teamsRouteMissing = false;

// Sentinel for the "No project" (unassigned) choice in the Project <Select>.
// It must be a non-empty string: Base UI's <Select.Value> treats an
// empty-string value as "nothing selected" and renders the placeholder, so an
// option with value '' shows "Select…" on the closed control even while its
// item carries a checkmark (ENG-1246). This value never reaches the server —
// `handleSubmit` resolves it to `project_id: null` (server → general), and it
// can't collide with a real project path.
const NO_PROJECT = '__no_project__';

// The Project select's value for a project: its path on this computer, its id
// in the cloud, whose projects carry no path here (ENG-4938).
const projectValue = (p) => p?.path || p?.id || '';
const NO_ITEMS = Object.freeze([]);
const NO_META = Object.freeze({});

// The server's value for "run on the account's default models". A run whose
// pinned model can't be served falls back to it.
const DEFAULT_MODEL = 'default';

// Cadence values and their label keys (scheduleTaskModal.cadence.*).
const CADENCE_OPTIONS = [
  { value: 'once',     key: 'once' },
  { value: 'every_15_minutes', key: 'every15' },
  { value: 'every_30_minutes', key: 'every30' },
  { value: 'hourly',   key: 'hourly' },
  { value: 'daily',    key: 'daily' },
  { value: 'weekdays', key: 'weekdays' },
  { value: 'weekly',   key: 'weekly' },
  { value: 'monthly',  key: 'monthly' },
];

// Mon first, as a week reads; values are JS getDay() numbers.
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const fieldInput = {
  width: '100%', boxSizing: 'border-box',
  padding: '8px 10px', borderRadius: 7,
  background: 'var(--surface-2)',
  border: '1px solid var(--line)',
  color: 'var(--ink)',
  fontFamily: FONT_BODY, fontSize: 13.5,
  outline: 'none',
};

// Selects sit alongside the surface-2 text inputs above, so the trigger
// carries the same background/radius (Select's own default is the
// bordered var(--surface) look used in bordered form fields elsewhere).
const fieldSelectStyle = {
  background: 'var(--surface-2)',
  borderRadius: 7,
};

export default function ScheduleTaskModal({
  open, onClose, onSubmit,
  task,                    // when set → edit mode
  initial = null,          // new schedule only: what to start from (startingForm)
  projects: localProjects = [],
  models: localModels = [],
  modelMeta: localModelMeta = {},
  connectors: localConnectors = [],  // the account's connections; a task can leave some out
  defaultProjectPath = '',
  busy = false,
  agentLabel,
  // The person's cloud (useCloudSchedules), desktop only (ENG-4938): with it,
  // a new task asks where it runs, and a cloud task uses the cloud's own
  // projects, connections and model catalog.
  cloud = null,
}) {
  const { t } = useTranslation('projects');
  const isEdit = !!task;
  const [location, setLocation] = useState(LOCATION.LOCAL);
  const inCloud = isEdit ? isCloudItem(task) : location === LOCATION.CLOUD;
  const askLocation = !isEdit && !!cloud && showsCloud(cloud.state);
  const cloudUnavailableReason = cloud?.state === CLOUD_STATE.SIGNED_OUT
    ? t('scheduleTaskModal.location.signInFirst')
    : cloud?.state === CLOUD_STATE.UNREACHABLE ? t('scheduleTaskModal.location.unreachable') : '';
  const projects = inCloud ? (cloud?.projects || NO_ITEMS) : localProjects;
  // A cloud task picks from the cloud's own catalog (useCloudSchedules).
  const models = inCloud ? (cloud?.models || NO_ITEMS) : localModels;
  const modelMeta = inCloud ? (cloud?.modelMeta || NO_META) : localModelMeta;
  const connectors = inCloud ? (cloud?.connectors || NO_ITEMS) : localConnectors;
  // The projects an edited task's stored id resolves against. Not `projects`:
  // that one follows the location choice, and switching it must not reset
  // the form.
  const hydrateProjects = task && isCloudItem(task) ? (cloud?.projects || NO_ITEMS) : localProjects;
  const displayName = productName(agentLabel);
  const cadenceOptions = CADENCE_OPTIONS.map(({ value, key }) => ({ value, label: t(`scheduleTaskModal.cadence.${key}`) }));
  const weekdayOptions = WEEKDAY_ORDER.map((d) => ({ value: String(d), label: weekdayName(d) }));
  // Monthly: a day of the month, or the first to last weekday of the month.
  const monthPickOptions = [
    { value: 'day', label: t('scheduleTaskModal.monthBy.day') },
    { separator: true },
    ...MONTH_WEEKS.map((week) => ({ value: String(week), label: t(`scheduleTaskModal.monthBy.week${week === -1 ? 'Last' : week}`) })),
  ];
  const monthDayOptions = Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));

  const [form, setForm] = useState(() => emptyForm({ defaultProjectPath }));
  const [error, setError] = useState(null);
  // Each rejection scrolls the alert, even when the message repeats.
  const reportError = (message) => setError({ message });
  // The error sits at the end of a body that scrolls, so a rejected save
  // would look like a click that did nothing until it is brought into view.
  const errorRef = useRef(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);
  // Most tasks keep every connection, so the list stays behind a summary
  // until someone asks to change it.
  const [pickingConnections, setPickingConnections] = useState(false);
  // Whether the person has connected Microsoft Teams (Bot), which only a
  // self-hosted web install offers; anywhere else the route isn't there.
  const [teamsConnected, setTeamsConnected] = useState(false);
  // Each opening starts unconnected until Teams answers again; reset while
  // rendering, as React advises, rather than in the effect that asks.
  const [teamsAskedOpen, setTeamsAskedOpen] = useState(open);
  if (teamsAskedOpen !== open) {
    setTeamsAskedOpen(open);
    setTeamsConnected(false);
  }

  useEffect(() => {
    if (!open || !host.isWeb || teamsRouteMissing) return undefined;
    let live = true;
    fetchTeamsBotConnection()
      .then((c) => { if (live) setTeamsConnected(c?.state === 'connected'); })
      .catch((err) => {
        if (err?.status === 404) teamsRouteMissing = true;
        if (live) setTeamsConnected(false);
      });
    return () => { live = false; };
  }, [open]);
  // A task already sending to Teams keeps the option, so it can be turned off.
  const showTeams = teamsConnected || !!task?.deliverToTeams;

  // Whenever the modal opens (or the editing target changes), reset
  // form state so reopening doesn't show stale fields from a previous
  // pass.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setPickingConnections(false);
    if (task) {
      // The server keys the project association by `projectId` (a UUID) and
      // the form's Project select uses the project PATH as its value. Hydrate
      // by resolving the stored id back to a path via `projects` (ENG-1255).
      const match = task.projectId ? hydrateProjects.find((p) => p.id === task.projectId) : null;
      setLocation(isCloudItem(task) ? LOCATION.CLOUD : LOCATION.LOCAL);
      const timezone = usableZone(task.timezone);
      const at = task.nextRunAt && !Number.isNaN(new Date(task.nextRunAt).getTime())
        ? whenFromDate(task.nextRunAt, task.cadence || 'daily', timezone, task.recurrence)
        : { ...defaultWhen(new Date(), timezone), cadence: task.cadence || 'daily' };
      setForm({
        title:       task.title || '',
        prompt:      task.prompt || '',
        projectPath: projectValue(match) || (isCloudItem(task) ? NO_PROJECT : defaultProjectPath) || NO_PROJECT,
        model:       task.model || DEFAULT_MODEL,
        deliverToTeams: !!task.deliverToTeams,
        disabledConnections: scheduleConnectionExclusions(task.disabledConnections),
        timezone,
        ...at,
      });
    } else {
      // A new task starts on this computer: it may use local files.
      setLocation(LOCATION.LOCAL);
      setForm(startingForm(emptyForm({ defaultProjectPath }), initial));
    }
  }, [open, task?.id, defaultProjectPath, hydrateProjects, initial]);

  const update = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  // The other side's projects and connections mean nothing here, so they reset.
  const changeLocation = (next) => {
    setLocation(next);
    setForm((f) => ({
      ...f,
      projectPath: next === LOCATION.CLOUD ? NO_PROJECT : (defaultProjectPath || NO_PROJECT),
      model: DEFAULT_MODEL,
      disabledConnections: [],
    }));
  };
  // Switching zone keeps the clock time and day the user picked, so "9:00"
  // stays 9:00 and only the zone it's read in changes.
  const zoneOptions = useMemo(
    () => zoneChoices(task?.timezone).map((z) => ({ value: z, label: timeZoneLabel(z) })),
    [task?.timezone],
  );
  const upcoming = useMemo(() => formRuns(form, task, new Date()), [form, task]);
  const zone = timeZoneLabel(form.timezone);
  // The same models the chat composer offers. With platform UI off, the
  // operator's picker decides: off shows no field at all (the operator's
  // own models run), and otherwise only the models it offers.
  const pickable = useMemo(() => {
    if (PLATFORM_UI) return models;
    return modelPickerMode() === 'off' ? [] : offeredModels(models, modelMeta?.modelEnabled);
  }, [models, modelMeta?.modelEnabled]);
  const showModel = PLATFORM_UI || pickable.length > 0;
  const modelOptions = useMemo(() => [
    { value: DEFAULT_MODEL, label: t('scheduleTaskModal.accountDefault'), pin: 'top' },
    // A pin the catalog no longer lists stays selectable as itself, where
    // the user picks freely; an operator's list offers only its own models.
    ...buildModelPickerOptions(
      PLATFORM_UI ? withModelPickerFallback(pickable, form.model === DEFAULT_MODEL ? '' : form.model) : pickable,
      modelMeta,
    ),
  ], [pickable, modelMeta, form.model, t]);
  // What is sent: the pick when it's on offer, else the default.
  const sentModel = !showModel
    ? DEFAULT_MODEL
    : (PLATFORM_UI || pickable.some((m) => m.id === form.model) ? form.model : DEFAULT_MODEL);

  async function handleSubmit({ runOnce = false } = {}) {
    if (!form.prompt.trim()) {
      reportError(t('scheduleTaskModal.errorNoPrompt', { agent: displayName }));
      return;
    }
    if (form.cadence === 'weekly' && !(form.days || []).length) {
      reportError(t('scheduleTaskModal.errorPickDays'));
      return;
    }
    // A preview can outlive its next occurrence while the dialog stays open.
    const first = formRuns(form, task, new Date())[0];
    if (!first) {
      reportError(form.cadence === 'once' ? t('scheduleTaskModal.errorPickFutureTime') : t('scheduleTaskModal.errorPickTime'));
      return;
    }
    setError(null);
    // Still inside the click, which browsers require before they will ask.
    askToNotify();
    // The server keys the project association by `project_id` (a UUID); a
    // bare name is silently dropped and the schedule falls back to the general
    // project (ENG-1255). Resolve the selected path → project id via
    // `projects`. The "No project" sentinel sends null (server → general).
    const projectMatch = form.projectPath === NO_PROJECT
      ? null
      : projects.find((p) => projectValue(p) === form.projectPath);
    const payload = {
      title:        form.title.trim() || form.prompt.trim().slice(0, 80),
      prompt:       form.prompt,
      cadence:      form.cadence,
      // The days a weekly or monthly task runs on; null for other cadences.
      recurrence:   recurrenceFromWhen(form),
      timezone:     form.timezone,
      next_run_at:  first.toISOString(),
      project_id:   projectMatch?.id || null,
      // Sent even when it's the default, so an edit can clear a pin.
      model:        sentModel,
      // Sent even when empty, so an edit can give a task every connection back.
      disabled_connections: form.disabledConnections,
    };
    if (showTeams) payload.deliver_to_teams = form.deliverToTeams;
    // A one-off that already ran stays off when only its time changes, so a
    // new time in the future turns it back on: "from the next run" is true.
    if (isEdit && form.cadence === 'once' && task.state === 'done') {
      payload.enabled = true;
    }
    try {
      await onSubmit(payload, task?.id || null, { runOnce, location: inCloud ? LOCATION.CLOUD : LOCATION.LOCAL });
      onClose?.();
    } catch (err) {
      reportError(err?.message || t('scheduleTaskModal.errorSave'));
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      labelledBy="schedule-modal-title"
      // Don't dismiss while saving.
      dismissible={!busy}
    >
      <ModalHeader
        id="schedule-modal-title"
        title={isEdit ? t('scheduleTaskModal.editTitle') : t('scheduleTaskModal.createTitle')}
        subtitle={isEdit
          ? t('scheduleTaskModal.editSubtitle')
          : host.isWeb
            ? t('scheduleTaskModal.createSubtitleWeb', { agent: displayName })
            : inCloud
              ? t('scheduleTaskModal.createSubtitleCloud', { agent: displayName })
              : t('scheduleTaskModal.createSubtitleDesktop', { agent: displayName })}
        onClose={onClose}
      />
      <ModalBody padding="18px 20px">
        <div className="flex flex-col gap-[18px]">
          {askLocation && (
            <LocationChoice
              value={inCloud ? LOCATION.CLOUD : LOCATION.LOCAL}
              onChange={changeLocation}
              label={t('scheduleTaskModal.location.label')}
              localLabel={t('scheduleTaskModal.location.local')}
              localDescription={t('scheduleTaskModal.location.localDescription')}
              cloudLabel={t('scheduleTaskModal.location.cloud')}
              cloudDescription={t('scheduleTaskModal.location.cloudDescription')}
              cloudDisabledReason={cloudUnavailableReason}
            />
          )}
          <Field label={t('scheduleTaskModal.name')} optional>
            <Input
              value={form.title}
              onChange={(v) => update('title', v)}
              placeholder={t('scheduleTaskModal.namePlaceholder')}
              style={fieldInput}
            />
          </Field>

          <Field label={t('scheduleTaskModal.promptLabel', { agent: displayName })}>
            <Textarea
              value={form.prompt}
              onChange={(v) => update('prompt', v)}
              placeholder={t('scheduleTaskModal.promptPlaceholder', { agent: displayName })}
              rows={4}
              autoFocus
              style={{ ...fieldInput, resize: 'vertical', lineHeight: 1.45 }}
            />
          </Field>

          <div className="flex flex-col gap-2.5">
            <span className="inline-flex items-center gap-1 text-sm font-medium text-ink-2">
              {t('scheduleTaskModal.when')}
              {/* What happens when the app is closed at the task's time:
                  too long to sit under the field, so it's a tooltip. */}
              <Tooltip content={missedRunText(form.cadence)}>
                <button
                  type="button"
                  aria-label={missedRunLabel()}
                  className="inline-flex cursor-help border-0 bg-transparent p-0 text-ink-3 hover:text-ink"
                >
                  {Ico.info(12)}
                </button>
              </Tooltip>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={form.cadence}
                onValueChange={(v) => v && update('cadence', v)}
                ariaLabel={t('scheduleTaskModal.howOften')}
                width={160}
                style={fieldSelectStyle}
                options={cadenceOptions}
              />
              {form.cadence === 'weekly' && (
                <WeekdayToggles
                  days={form.days || []}
                  onChange={(days) => update('days', days)}
                  label={t('scheduleTaskModal.daysOfWeek')}
                />
              )}
              {form.cadence === 'monthly' && (
                <>
                  <Select
                    value={form.monthBy === 'weekday' ? String(form.week) : 'day'}
                    onValueChange={(v) => v && setForm((f) => (v === 'day'
                      ? { ...f, monthBy: 'day' }
                      : { ...f, monthBy: 'weekday', week: Number(v) }))}
                    ariaLabel={t('scheduleTaskModal.monthBy.label')}
                    width={110}
                    style={fieldSelectStyle}
                    options={monthPickOptions}
                  />
                  {form.monthBy === 'weekday' ? (
                    <Select
                      value={String(form.weekday)}
                      onValueChange={(v) => v && update('weekday', Number(v))}
                      ariaLabel={t('scheduleTaskModal.dayOfWeek')}
                      width={140}
                      style={fieldSelectStyle}
                      options={weekdayOptions}
                    />
                  ) : (
                    <Select
                      value={String(form.monthDay)}
                      onValueChange={(v) => v && update('monthDay', Number(v))}
                      ariaLabel={t('scheduleTaskModal.dayOfMonth')}
                      width={80}
                      style={fieldSelectStyle}
                      options={monthDayOptions}
                    />
                  )}
                </>
              )}
              {form.cadence === 'once' && (
                <Input
                  type="date"
                  aria-label={t('scheduleTaskModal.date')}
                  value={form.date}
                  onChange={(v) => update('date', v)}
                  style={{ ...fieldInput, width: 170 }}
                />
              )}
              <span className="px-0.5 text-sm text-ink-3">{INTERVAL_MINUTES[form.cadence] ? t('scheduleTaskModal.atMinute') : t('scheduleTaskModal.at')}</span>
              <Input
                type="time"
                aria-label={t('scheduleTaskModal.time')}
                value={form.time}
                onChange={(v) => update('time', v)}
                style={{ ...fieldInput, width: 130 }}
              />
              {zoneOptions.length > 1 ? (
                <Select
                  value={form.timezone}
                  onValueChange={(v) => v && update('timezone', v)}
                  ariaLabel={t('scheduleTaskModal.timeZone')}
                  width={180}
                  style={fieldSelectStyle}
                  options={zoneOptions}
                />
              ) : (
                <span className="text-[12.5px] text-ink-3">{zone}</span>
              )}
            </div>
            {/* The schedule read back, so what is saved is what was meant. */}
            <div className="flex flex-col gap-1 rounded-card-row bg-surface-2 px-3.5 py-3" aria-live="polite">
              <span className="text-sm font-semibold text-ink">{describeWhen(form)}, {zone}</span>
              <span className="text-[12.5px] text-ink-3">
                {upcoming.length
                  ? t('scheduleTaskModal.nextRuns', { count: upcoming.length, runs: upcoming.map((d) => formatRun(d, new Date(), form.timezone)).join(' · ') })
                  : t('scheduleTaskModal.timePassed')}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-[1fr_1fr] gap-[14px]">
            <Field label={t('scheduleTaskModal.project')}>
              <Select
                value={form.projectPath}
                onValueChange={(v) => update('projectPath', v)}
                ariaLabel={t('scheduleTaskModal.project')}
                style={fieldSelectStyle}
                options={[
                  // "No project" is the unassigned mode, not a project — divide
                  // it from the real projects (which map 1:1 to the projects page).
                  { value: NO_PROJECT, label: t('scheduleCommon.noProject') },
                  { separator: true },
                  // A cloud task's projects are the cloud's: marked, since each side
                  // can have a project of the same name (each has its own General).
                  ...projects.map((p) => ({
                    value: projectValue(p),
                    label: projectLabel(p),
                    ...(inCloud ? { icon: <ProjectPlaceIcon cloud size={13} /> } : {}),
                  })),
                ]}
              />
            </Field>
            {showModel && (
              <Field label={t('scheduleTaskModal.model')}>
                <ModelSelect
                  value={sentModel}
                  onValueChange={(v) => v && update('model', v)}
                  ariaLabel={t('scheduleTaskModal.model')}
                  variant="field"
                  style={fieldSelectStyle}
                  options={modelOptions}
                  onOpenChange={(open) => {
                    if (open) Promise.resolve().then(() => modelMeta?.onRefresh?.()).catch(() => {});
                  }}
                />
              </Field>
            )}
          </div>

          {connectors.length > 0 && (() => {
            const used = connectors.filter((c) => !form.disabledConnections.some((d) => matchesScheduleExclusion(d, c, connectors)));
            const summary = used.length === connectors.length
              ? t('scheduleTaskModal.connectionsAll', { count: connectors.length })
              : t('scheduleTaskModal.connectionsSome', { used: used.length, total: connectors.length });
            const keyOf = (c) => (c.datasourceId != null ? `datasource:${c.datasourceId}` : connectionMuteKey(c.engine, c.name));
            return (
              // A group, not a Field: Field names its one control after its
              // label, and each box here needs its own name.
              <div role="group" aria-labelledby="schedule-connections-label" className="flex flex-col">
                <span id="schedule-connections-label" className="mb-1.5 text-sm font-medium text-ink-2">
                  {t('scheduleTaskModal.connections')}
                </span>
                {pickingConnections ? (
                  <div className="flex flex-col rounded-lg border border-solid border-line">
                    <div className="flex items-center gap-2 border-0 border-b border-solid border-line py-1 pl-2.5 pr-1">
                      <span className="flex-1 text-[13px] text-ink-2">{summary}</span>
                      <Button size="sm" variant="subtle" onClick={() => setPickingConnections(false)}>
                        {t('scheduleTaskModal.connectionsDone')}
                      </Button>
                    </div>
                    <div className="flex flex-col gap-1.5 p-2.5">
                      {connectors.map((c) => {
                        const { title, subtitle } = listedConnectionIdentity(c, connectors);
                        return (
                          <label key={keyOf(c)} className="flex items-center gap-2 text-[13px] cursor-pointer">
                            <Checkbox
                              size="sm"
                              checked={used.includes(c)}
                              onCheckedChange={(on) => update('disabledConnections', toggleScheduleExclusion(form.disabledConnections, c, on, connectors))}
                            />
                            <ConnectionLabel connection={c} title={title} subtitle={subtitle} />
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="flex h-10 items-center gap-2.5 rounded-md border border-solid border-line pl-2.5 pr-1">
                    <span aria-hidden="true" className="flex items-center gap-1">
                      {used.slice(0, 5).map((c) => {
                        const { title } = listedConnectionIdentity(c, connectors);
                        return <ConnectionLogo key={keyOf(c)} engine={c.engine || 'unknown'} label={title} custom={c.custom} logoColor={c.logo_color} size={16} />;
                      })}
                    </span>
                    <span className="flex-1 text-[13px] text-ink-2">{summary}</span>
                    <Button size="sm" variant="subtle" onClick={() => setPickingConnections(true)}>
                      {t('scheduleTaskModal.connectionsChange')}
                    </Button>
                  </div>
                )}
              </div>
            );
          })()}
          {showTeams && (
            <label htmlFor="schedule-send-to-teams" className="flex cursor-pointer items-start gap-2.5">
              <Checkbox
                id="schedule-send-to-teams"
                checked={form.deliverToTeams}
                onCheckedChange={(v) => update('deliverToTeams', v)}
                aria-label={t('scheduleTaskModal.sendToTeams')}
                className="mt-0.5"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-ink-2">{t('scheduleTaskModal.sendToTeams')}</span>
                <span className="text-[12.5px] text-ink-3">
                  {teamsConnected
                    ? t('scheduleTaskModal.sendToTeamsHint', { agent: displayName })
                    : t('scheduleTaskModal.sendToTeamsNotConnected')}
                </span>
              </span>
            </label>
          )}

          {error && (
            <div ref={errorRef}>
              <Alert variant="danger">{error.message}</Alert>
            </div>
          )}
        </div>
      </ModalBody>
      {/* Footer is edit/create only — deleting a schedule lives on the task
          card/detail overflow menu (with its own confirm), not inside this
          form, so the footer never carries a destructive action. */}
      <ModalFooter
        cancel={(
          <Button variant="subtle" onClick={onClose} disabled={busy}>
            {t('scheduleTaskModal.cancel')}
          </Button>
        )}
      >
        {!isEdit && (
          // Create it and try it once now, rather than wait for its time
          // to find out whether the prompt works.
          <Button onClick={() => handleSubmit({ runOnce: true })} disabled={busy}>
            {t('scheduleTaskModal.saveAndRunOnce')}
          </Button>
        )}
        <Button
          variant="primary"
          onClick={() => handleSubmit()}
          disabled={busy}
        >
          {!isEdit && !busy && Ico.plus(14)}
          {busy ? t('scheduleTaskModal.saving') : (isEdit ? t('scheduleTaskModal.saveChanges') : t('scheduleTaskModal.schedule'))}
        </Button>
      </ModalFooter>
    </Modal>
  );
}


// ── Helpers ──

// An unrelated edit must not bring a deferred start forward. Only the timing
// controls relevant to this cadence determine whether the schedule changed.
function formRuns(form, task, now) {
  const original = task?.nextRunAt ? new Date(task.nextRunAt) : null;
  if (original && original > now) {
    const saved = whenFromDate(original, task.cadence || 'daily', task.timezone, task.recurrence);
    const unchanged = form.timezone === usableZone(task.timezone)
      && form.cadence === saved.cadence && form.time === saved.time
      && JSON.stringify(recurrenceFromWhen(form)) === JSON.stringify(recurrenceFromWhen(saved))
      && (form.cadence !== 'once' || form.date === saved.date);
    if (unchanged) return [original, ...nextRuns(form, original, 2, form.timezone)];
  }
  return nextRuns(form, now, 3, form.timezone);
}

// The days of the week a weekly task runs on, as a row of toggles, Monday
// first, sized like the form's other controls. Saving with none on asks for
// one (errorPickDays).
function WeekdayToggles({ days, onChange, label }) {
  const on = new Set(days.map(Number));
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex items-center gap-0.5 rounded-[7px] border border-line bg-surface-2 p-0.5"
    >
      {WEEKDAY_ORDER.map((day) => {
        const name = weekdayName(day);
        return (
          <Toggle
            key={day}
            pressed={on.has(day)}
            onPressedChange={(pressed) => onChange(pressed ? [...days, day] : days.filter((d) => Number(d) !== day))}
            aria-label={name}
            title={name}
            className={[
              'inline-flex h-[30px] min-w-[30px] cursor-pointer items-center justify-center rounded-[5px] border-0 px-1',
              'bg-transparent text-[12.5px] font-medium text-ink-3 hover:text-ink-2',
              'data-[pressed]:bg-accent-bg data-[pressed]:text-accent',
              'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
            ].join(' ')}
          >
            {weekdayInitial(day)}
          </Toggle>
        );
      })}
    </div>
  );
}

// A new schedule's form, from what the caller started it with: a prompt (a
// chat's "schedule this"), or a whole idea (the empty Scheduled Tasks page's
// starters, ENG-4937) with a title, cadence, time and weekly days. Anything
// not given keeps the blank form's value.
export function startingForm(blank, initial) {
  if (!initial) return blank;
  const picked = {};
  for (const key of ['title', 'prompt', 'cadence', 'time', 'weekday']) {
    if (initial[key] != null && initial[key] !== '') picked[key] = initial[key];
  }
  if (Array.isArray(initial.days) && initial.days.length) picked.days = initial.days;
  return { ...blank, ...picked };
}

function emptyForm({ defaultProjectPath }) {
  return {
    title: '',
    prompt: '',
    projectPath: defaultProjectPath || NO_PROJECT,
    model: DEFAULT_MODEL,
    deliverToTeams: false,
    disabledConnections: [],
    timezone: deviceZone(),
    ...defaultWhen(),
  };
}
