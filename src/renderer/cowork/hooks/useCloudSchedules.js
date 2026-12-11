import { useCallback, useEffect, useState } from 'react';
import { cloudApi } from '../api';
import { CLOUD_STATE } from '../lib/cloudErrors';
import { refreshCloud } from '../lib/cloudAvailability';
import { markCloud } from '../lib/cloudItems';
import { toDatasourceRows } from '../lib/datasourceConnectionRows';
import { recommendedModelOptions } from '../lib/settingsTransform';
import { stopScheduleRun } from '../lib/stopScheduleRun';

const NONE = Object.freeze([]);
const NO_META = Object.freeze({});
const EMPTY = Object.freeze({ scheduled: NONE, projects: NONE, connectors: NONE, models: NONE, modelMeta: NO_META });

/**
 * The cloud's model catalog as the schedule form's model picker reads it: a
 * cloud task always runs on MindsHub, so its list is the MindsHub one.
 * @param {object|null} data the cloud's /settings/recommended-models answer
 */
export function cloudModelPicker(data) {
  if (!data || typeof data !== 'object') return { models: NONE, modelMeta: NO_META };
  const models = recommendedModelOptions(data.recommendedModels, 'minds-cloud', data.modelLabels || {})
    .map((o) => ({ id: o.id, name: o.label }));
  return {
    models,
    modelMeta: {
      modelProviders: data.modelProviders,
      modelFamilies: data.modelFamilies,
      modelEnabled: data.modelEnabled,
      modelDisabledReasons: data.modelDisabledReasons,
      modelCoveredByTier: data.modelCoveredByTier,
      modelEfforts: data.modelEfforts,
    },
  };
}

// Module-level so a page's effect keyed on it doesn't re-run every render.
const fetchCloudRuns = (id, options) => cloudApi.fetchScheduleRuns(id, options);
const cancelCloudRun = (conversationId) => cloudApi.cancelResponse(conversationId);

// One read of everything the cloud's Scheduled section needs. Never throws:
// a refusal empties the list and has the shared cloud state look again.
async function loadCloudSchedules() {
  try {
    const [data, projects, datasources, catalog] = await Promise.all([
      cloudApi.fetchSchedules(),
      cloudApi.fetchProjects().catch(() => NONE),
      cloudApi.listDatasourceConnections().catch(() => NONE),
      cloudApi.fetchRecommendedModels().catch(() => null),
    ]);
    return {
      ...cloudModelPicker(catalog),
      scheduled: (Array.isArray(data?.schedules) ? data.schedules : []).map(markCloud),
      projects: Array.isArray(projects) ? projects : NONE,
      connectors: toDatasourceRows(datasources),
    };
  } catch (err) {
    // Signed out or gone since the probe: the shared state says so.
    if (err?.cloudKind) void refreshCloud();
    return EMPTY;
  }
}

// The person's cloud scheduled tasks (ENG-4938), and what the schedule form
// needs to make one: the cloud's projects and database connections. Read
// through the pass-through only while the cloud is ready, held in memory only,
// and kept apart from the local list: the local poll, the keep-awake hold and
// the sidebar count are about tasks that run on this computer.
//
// Every action is a cloud call; the list is read again after each one.
export function useCloudSchedules(cloudState) {
  const ready = cloudState === CLOUD_STATE.READY;
  const [data, setData] = useState(EMPTY);

  useEffect(() => {
    if (!ready) return undefined;
    let live = true;
    loadCloudSchedules().then((next) => { if (live) setData(next); });
    return () => { live = false; };
  }, [ready]);

  const refresh = useCallback(async () => {
    if (!ready) return NONE;
    const next = await loadCloudSchedules();
    setData(next);
    return next.scheduled;
  }, [ready]);

  const after = (call) => async (...args) => {
    const result = await call(...args);
    await refresh();
    return result;
  };

  // Nothing from the cloud shows while it isn't ready (signed out, gone).
  const shown = ready ? data : EMPTY;
  return {
    state: cloudState,
    scheduled: shown.scheduled,
    projects: shown.projects,
    connectors: shown.connectors,
    models: shown.models,
    modelMeta: shown.modelMeta,
    refresh,
    onCreate: after((payload) => cloudApi.createSchedule(payload)),
    onUpdate: after((id, payload) => cloudApi.updateSchedule(id, payload)),
    onDelete: after((id) => cloudApi.deleteSchedule(id)),
    onPause: after((id) => cloudApi.pauseSchedule(id)),
    onResume: after((id) => cloudApi.resumeSchedule(id)),
    // A cloud run happens in the cloud: nothing to open or attach to here.
    onRunNow: after((id, options) => cloudApi.runScheduleNow(id, options)),
    // Stop a cloud run the way a local one stops: its newest running run's
    // turn, cancelled through the cloud's responses/cancel.
    onStopRun: (id) => stopScheduleRun(id, { fetchRuns: fetchCloudRuns, cancel: cancelCloudRun, refresh }),
    fetchRuns: fetchCloudRuns,
  };
}
