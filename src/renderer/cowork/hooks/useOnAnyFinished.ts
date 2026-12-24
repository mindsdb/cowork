import { useEffect, useRef } from 'react';
import { finishedCids } from '../lib/messageQueue';

const splitKey = (key: string) => (key ? key.split('\n') : []);

// Calls `onFinished` once for each update in which something that was running
// stops. It compares ids, not counts: one task finishing while another starts
// in the same update leaves the count unchanged.
export function useOnAnyFinished(runningIds: Iterable<string>, onFinished: () => void) {
  const key = [...runningIds].sort().join('\n');
  const prevKey = useRef(key);
  useEffect(() => {
    const before = prevKey.current;
    prevKey.current = key;
    if (before !== key && finishedCids(splitKey(before), splitKey(key)).length) onFinished();
  }, [key, onFinished]);
}
