import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionEvent, TurnOpener } from '../../../../shared/factory-contract';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { agent as inboxAgent } from '../inbox/inboxFixtures';
import { HostedAgentTerminal } from './HostedAgentTerminal';
import { PicksNote } from './PicksNote';
import { useRunningPicks } from './useRunningPicks';
import { useSessionEvents } from './useSessionEvents';

/* The Terminal's own view needs xterm, so it keeps the gate it was drawn
   with; a writer's folder check reads desktop main, so the check shows only
   the name it gets. */
const terminal = vi.hoisted(() => ({ keysOff: undefined as boolean | undefined, readOnly: undefined as boolean | undefined }));
vi.mock('./AgentTerminal', () => ({
  AgentTerminal: ({ keysOff, readOnly }: { keysOff?: boolean; readOnly?: boolean }) => {
    Object.assign(terminal, { keysOff, readOnly });
    return null;
  },
}));
vi.mock('../start/WorktreeCheck', () => ({ useWorktreeAuthority: () => ({ call: undefined, refresh: () => {} }), ReclaimWorktree: ({ name }: { name: string }) => <p>Folder of {name}</p> }));
vi.mock('./useSessionEvents', async importOriginal => ({
  ...await importOriginal<typeof import('./useSessionEvents')>(), useSessionEvents: vi.fn(),
}));

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const GO = 'Your plan is approved. Go on to Code.\n\nAlso cover the empty-list case.';
const NOTE = /paste this line there/;
/* Build after its start again for a held approval, on the launch at seq 41,
   whose go desktop main didn't type. */
const build: HostedAgentInfo = {
  sessionId: SESSION, launchSeq: 41, name: 'build-12', flowAgent: 'build', workItemId: '00000012-0000-4000-8000-000000000012',
  cliVersion: null, model: null, effort: null, ultracode: false, permissionMode: null, cwd: '/work', commit: null,
  running: true, exitCode: null, untypedPlanGo: GO,
};

/* A turn the agent's events hold at `seq`. */
const turn = (seq: number, opened_by: TurnOpener = 'user'): SessionEvent => ({
  seq, at: '2026-12-15T12:00:00Z', session_id: SESSION, harness: 'claude_code', source: 'hook', prompt_id: null, partial_fields: [],
  kind: 'turn.started', data: { turn_index: 1, opened_by, prompt: GO, spans: [], command: null },
});

let events: SessionEvent[] = [];
beforeEach(() => {
  events = [];
  vi.mocked(useSessionEvents).mockReset();
  vi.mocked(useSessionEvents).mockImplementation(() => ({
    events, loaded: true, error: false, unavailable: false, syncedAt: null, retry: () => {},
  }));
});

it("names the agent by its kind in its folder's notice", () => {
  render(<HostedAgentTerminal agent={build} />);
  expect(screen.getByText('Folder of Build')).toBeVisible();
});

describe("the Terminal's note of a plan's go that Cowork didn't type", () => {
  it("shows the go while no turn started in its launch, and reads the agent's events for it", () => {
    /* A turn of the launch before the start again is no prompt of this one. */
    events = [turn(30)];
    render(<HostedAgentTerminal agent={build} />);
    expect(screen.getByText(NOTE)).toHaveAttribute('role', 'status');
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
    expect(useSessionEvents).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ active: true }));
  });

  it("clears the go on its launch's first prompt", () => {
    const view = render(<HostedAgentTerminal agent={build} />);
    expect(screen.getByText(NOTE)).toBeVisible();
    events = [turn(30), turn(44)];
    view.rerender(<HostedAgentTerminal agent={{ ...build }} />);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  /* The sidecar still holds the go then, and nothing types it again. */
  it("keeps the go while only another session's messages started turns in its launch, and clears it on the next prompt", () => {
    events = [turn(30), turn(44, 'peer_message'), turn(47, 'peer_message')];
    const view = render(<HostedAgentTerminal agent={build} />);
    expect(screen.getByText(NOTE)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
    events = [...events, turn(50)];
    view.rerender(<HostedAgentTerminal agent={{ ...build }} />);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('reads no events, and shows nothing, where no go waits or the launch stopped running', () => {
    const view = render(<HostedAgentTerminal agent={{ ...build, untypedPlanGo: null }} />);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(useSessionEvents).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ active: false }));
    view.rerender(<HostedAgentTerminal agent={{ ...build, running: false, exitCode: 0 }} />);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(useSessionEvents).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ active: false }));
  });
});

describe("the Terminal's note of a plan's restart", () => {
  const LINE = 'Restarting Build on effort high with Ultracode off.';
  const restarting: HostedAgentInfo = { ...build, untypedPlanGo: null, planRestart: { effort: 'high', ultracode: false } };
  /* The Terminal with the note its pages draw under it. */
  function Terminal({ agent }: { agent: HostedAgentInfo }) {
    const { note } = useRunningPicks({ sessionId: SESSION, harness: 'claude_code', row: inboxAgent(SESSION, build.workItemId), hosted: agent });
    return <><HostedAgentTerminal agent={agent} /><PicksNote agentName="Build" note={note} /></>;
  }

  it('names the agent, the effort as its lowercase word and Ultracode, says nothing else, and takes none of the user\'s keys', () => {
    const view = render(<Terminal agent={restarting} />);
    const note = screen.getByRole('status');
    expect(note).toHaveTextContent(LINE);
    expect(note.textContent).toBe(LINE);
    expect(terminal.keysOff).toBe(true);
    /* Nothing on the page reads as a failure or a refusal. */
    expect(view.container.textContent).not.toMatch(/Error|Denied|Interrupted/);
    view.rerender(<Terminal agent={{ ...restarting, planRestart: { effort: 'xhigh', ultracode: true } }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Restarting Build on effort xhigh with Ultracode on.');
  });

  it("shows the note while the process that ends has exited, and keys come back once it's gone", () => {
    const view = render(<Terminal agent={{ ...restarting, running: false }} />);
    expect(screen.getByRole('status')).toHaveTextContent(LINE);
    expect(terminal.keysOff).toBe(true);
    view.rerender(<Terminal agent={{ ...restarting, planRestart: null }} />);
    expect(screen.queryByText(LINE)).toBeNull();
    expect(terminal.keysOff).toBe(false);
  });

  it('gives way to the go Cowork could not type, which takes the keys again', () => {
    render(<Terminal agent={{ ...restarting, planRestart: null, untypedPlanGo: GO }} />);
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.getByText(NOTE)).toBeVisible();
    expect(terminal.keysOff).toBe(false);
  });
});
