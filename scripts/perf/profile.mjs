// Self time per function in a CDP CPU profile, and the busy total.
export function topFunctions(profile, count = 10) {
  const byId = new Map(profile.nodes.map(node => [node.id, node]));
  const self = new Map();
  const deltas = profile.timeDeltas;
  profile.samples.forEach((id, index) => {
    const node = byId.get(id);
    const frame = node.callFrame;
    if (['(idle)', '(program)', '(garbage collector)'].includes(frame.functionName) && frame.url === '') {
      const key = frame.functionName;
      self.set(key, (self.get(key) ?? 0) + (deltas[index + 1] ?? 0) / 1000);
      return;
    }
    const file = frame.url.split('/').pop()?.split('?')[0] ?? '';
    const key = `${frame.functionName || '(anonymous)'} ${file}:${frame.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + (deltas[index + 1] ?? 0) / 1000);
  });
  const entries = [...self.entries()].filter(([key]) => key !== '(idle)');
  const busy = entries.reduce((sum, [, ms]) => sum + ms, 0);
  const lines = entries.sort((a, b) => b[1] - a[1]).slice(0, count).map(([key, ms]) => `${ms.toFixed(1)} ms ${key}`);
  return { lines, busy };
}
