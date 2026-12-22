import i18n from '../../lib/i18n';

const msg = (key) => i18n.t(`messages.stopScheduleRun.${key}`, { ns: 'projects' });

async function readRuns(id, fetchRuns) {
  try {
    const { runs = [] } = await fetchRuns(id, { limit: 5, strict: true });
    return runs;
  } catch {
    throw new Error(msg('unreachable'));
  }
}

// Stop a scheduled task's run in flight. Every way this can't stop anything
// says so, rather than returning as if the run stopped.
export async function stopScheduleRun(id, { fetchRuns, cancel, refresh }) {
  const runs = await readRuns(id, fetchRuns);
  const going = runs.filter((r) => r.status === 'running');
  // A `claimed` run is still setting up: its turn hasn't started, so there is
  // nothing to stop yet.
  const running = going.find((r) => r.phase !== 'claimed' && r.conversationId);
  if (running) {
    const result = await cancel(running.conversationId);
    if (result?.status === 'error') throw new Error(msg('failed'));
    if (result?.status === 'gone' || result?.cancelled === false) {
      // The run can be executing before its turn accepts cancellation.
      const latest = await readRuns(id, fetchRuns);
      const sameRun = latest.find((r) => r.id === running.id);
      if (!sameRun || sameRun.status === 'running') {
        await refresh();
        throw new Error(msg('failed'));
      }
    }
  } else if (going.length) {
    await refresh();
    throw new Error(msg('starting'));
  }
  // With no run going, it already ended, and the refresh shows how.
  await refresh();
}
