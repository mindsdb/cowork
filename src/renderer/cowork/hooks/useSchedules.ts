import { useState, useCallback, useRef } from 'react';
import {
  fetchSchedules,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  pauseSchedule,
  resumeSchedule,
} from '../api';
import { trackScheduleCreated } from '../lib/analytics';
import { forgetSchedule } from '../lib/scheduledAnswers';

type Schedule = { id: string; state: string; cadence: string; title?: string; prompt?: string; autoPausedAt?: string | null; running?: boolean; nextRunAt?: string };
type Payload = Record<string, unknown> & { cadence?: string };

// Scheduled-task data and its CRUD lifecycle: the schedule list, a refresh
// that writes it, and the create/update/delete/pause/resume handlers (each refreshes so the list
// reflects the server immediately).
//
// Deliberately scoped to schedule *data*. Three schedule-adjacent things
// stay in App.jsx because they cross into other domains:
//   - the self-adjusting poll effect (it also syncs newly-produced
//     conversations into the task list)
//   - `selectedScheduleId` (schedule-detail navigation state, set alongside
//     the router in several places)
//   - `handleRunScheduleNow` (navigates to the new run and refreshes the app)
export function useSchedules() {
  // Which conversations are a schedule's runs comes with each conversation
  // (`scheduledId`), not with this list, so the list stays the same size
  // however long a schedule's history.
  const [scheduled, setScheduled] = useState<Schedule[]>([]);

  const lastListRef = useRef<Schedule[]>([]);
  const latestRead = useRef(0);

  const refreshSchedules = useCallback(async () => {
    const request = ++latestRead.current;
    const data: { schedules?: Schedule[] } | null = await fetchSchedules();
    // A mutation starts its own refresh. Older polls must not overwrite
    // its result or feed stale runs back to the polling loop.
    if (request !== latestRead.current) return null;
    if (!data) {
      // A failed read keeps what was last known, so a run in flight still
      // holds the machine awake. A new list (same items) says it again: the
      // shell lets a hold lapse when it stops hearing it.
      const kept = [...lastListRef.current];
      setScheduled(kept);
      return null; // Retry at the minimum delay even with an empty cache.
    }
    const list = data.schedules || [];
    lastListRef.current = list;
    setScheduled(list);
    return list;
  }, []);

  // Returns the created schedule, so a caller can run it once at once.
  // `from` names the place it was created from, for schedule_created.
  const handleCreateSchedule = async (payload: Payload, from?: 'answer' | 'scheduled_page') => {
    const created = await createSchedule(payload);
    trackScheduleCreated({ from, cadence: payload?.cadence });
    await refreshSchedules();
    return created;
  };

  const handleUpdateSchedule = async (id: string, payload: Payload) => {
    await updateSchedule(id, payload);
    await refreshSchedules();
  };

  const handleDeleteSchedule = async (id: string) => {
    await deleteSchedule(id);
    forgetSchedule(id);
    await refreshSchedules();
  };

  const handlePauseSchedule = async (id: string) => {
    await pauseSchedule(id);
    await refreshSchedules();
  };

  const handleResumeSchedule = async (id: string) => {
    await resumeSchedule(id);
    await refreshSchedules();
  };

  return {
    scheduled,
    refreshSchedules,
    handleCreateSchedule,
    handleUpdateSchedule,
    handleDeleteSchedule,
    handlePauseSchedule,
    handleResumeSchedule,
  };
}
