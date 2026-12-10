import { useCallback, useEffect, useState } from 'react';
import { cloudApi } from '../api';
import { CLOUD_STATE } from '../lib/cloudErrors';
import { refreshCloud } from '../lib/cloudAvailability';
import { markCloud } from '../lib/cloudItems';
import { toDatasourceRows } from '../lib/datasourceConnectionRows';

const NONE = Object.freeze([]);
const EMPTY = Object.freeze({ scheduled: NONE, projects: NONE, connectors: NONE });

// Module-level so a page's effect keyed on it doesn't re-run every render.
const fetchCloudRuns = (id, options) => cloudApi.fetchScheduleRuns(id, options);

// One read of everything the cloud's Scheduled section needs. Never throws:
// a refusal empties the list and has the shared cloud state look again.
async function loadCloudSchedules() {
  try {
    const [data, projects, datasources] = await Promise.all([
      cloudApi.fetchSchedules(),
      cloudApi.fetchProjects().catch(() => NONE),
      cloudApi.listDatasourceConnections().catch(() => NONE),
    ]);
    return {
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
    refresh,
    onCreate: after((payload) => cloudApi.createSchedule(payload)),
    onUpdate: after((id, payload) => cloudApi.updateSchedule(id, payload)),
    onDelete: after((id) => cloudApi.deleteSchedule(id)),
    onPause: after((id) => cloudApi.pauseSchedule(id)),
    onResume: after((id) => cloudApi.resumeSchedule(id)),
    // A cloud run happens in the cloud: nothing to open or attach to here.
    onRunNow: after((id, options) => cloudApi.runScheduleNow(id, options)),
    fetchRuns: fetchCloudRuns,
  };
}
