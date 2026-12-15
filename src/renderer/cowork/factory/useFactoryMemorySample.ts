import { useSyncExternalStore } from 'react';
import type { FactoryMemoryReading } from '../../../shared/factory-launch';
import { factoryLaunch } from '../../platform/host';

const listeners = new Set<() => void>();
let sample: FactoryMemoryReading | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let activeRead: object | undefined;

async function refresh() {
  if (activeRead) return;
  const read = {};
  activeRead = read;
  let next: FactoryMemoryReading | null;
  try { next = await factoryLaunch.readMemory(); }
  catch { next = null; }
  if (activeRead !== read) return;
  activeRead = undefined;
  sample = next;
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    void refresh();
    timer = setInterval(refresh, 15_000);
  }
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      clearInterval(timer);
      activeRead = undefined;
      sample = null;
    }
  };
}

function subscribeNothing() {
  return () => {};
}

function readSample() {
  return sample;
}

function readNothing() {
  return null;
}

/* Reads pressure immediately and every fifteen seconds while a surface that
   reads it is open and `enabled`, one reading shared by every such surface;
   null before the first answer and after a failed read. For the Start box the
   last sample is telemetry for the click, and a missing sample never prevents
   that click or holds up launching the agent. A next-agent ask card reads it
   too, for its Not now and for an ended card's Start and Rerun, which carry
   the level the same way. A surface that sends no answer carrying the memory
   level passes `enabled` false, reads nothing and gets null. */
export function useFactoryMemorySample(enabled = true): FactoryMemoryReading | null {
  return useSyncExternalStore(enabled ? subscribe : subscribeNothing, enabled ? readSample : readNothing);
}
