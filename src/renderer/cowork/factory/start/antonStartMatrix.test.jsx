import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { agentProposal } from '../asks/types';
import { availablePicks, storedPath } from '../workPicks/pickSettings';
import { useHostedStart } from './HostedStartComposer';
import { startBoxPick, validStartPrefill } from './firstStart';
import matrix from './antonStartMatrix.json';

const host = vi.hoisted(() => ({
  supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(),
  readMemory: async () => null, preflight: async () => [], projectChecks: async () => [],
}));
vi.mock('../../../platform/host', async original => ({ ...await original(), factoryLaunch: host }));

// Both surfaces submit through this hook. Count the calls that actually reach
// its launch callback, including attempts made with a disabled Start.
async function dispatched(pick, flowAgent, ready, startLine) {
  const onStart = vi.fn();
  const view = renderHook(() => useHostedStart({
    pick, flowAgent, ready, startLine, onStart, projectId: 'project', repositories: [],
  }));
  await act(async () => {}); // Settle the fixture's preflight and memory reads.
  await act(async () => view.result.current.submit());
  view.unmount();
  return onStart.mock.calls.map(([sent]) => sent.harness);
}

// Run this same file and fixture in a checkout of the merge base with
// FACTORY_ANTON_MATRIX_REVISION=base. Set FACTORY_ANTON_MATRIX_OUT to a file
// to record the observed column on either revision.
it('compares kind defaults, first starts and hand-offs for every desktop capability combination', async () => {
  const observed = {};
  for (const terminal of [false, true]) {
    for (const service of [false, true]) {
      host.supportsHostedClaude.mockReturnValue(terminal);
      host.supportsEngine.mockReturnValue(service);
      const shell = 'terminal=' + terminal + ',service=' + service;
      const result = { kindDefaults: [], firstStart: [], handoff: [] };
      const { options } = availablePicks();
      for (const harness of matrix.harnesses) {
        const pick = { harness, model: null, effort: null, ultracode: false };
        const prefill = { ...pick, mode: 'manual', launch_mode: harness === 'claude_code' ? 'own_login' : null };
        if (options.some(option => option.path === storedPath(prefill))) result.kindDefaults.push(harness);
        const first = { prefill_source: 'kind_of_work_table', prefill };
        result.firstStart.push(...await dispatched(startBoxPick(pick), 'start_work', validStartPrefill(first)));
        const proposal = { ...prefill, flow_agent: 'pr_review', start_line: 'Review the current change.' };
        const offered = agentProposal({ kind: 'next_agent', proposal, handoff: { kind: 'next' } });
        result.handoff.push(...await dispatched(pick, proposal.flow_agent, !!offered?.startable, proposal.start_line));
      }
      observed[shell] = result;
    }
  }
  if (process.env.FACTORY_ANTON_MATRIX_OUT) {
    writeFileSync(process.env.FACTORY_ANTON_MATRIX_OUT, JSON.stringify(observed, null, 2) + '\n');
  }
  const revision = process.env.FACTORY_ANTON_MATRIX_REVISION ?? 'head';
  expect(observed).toEqual(matrix[revision]);
});
