import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { PLAN_NOTE_MAX_CHARS } from '../../../../shared/factory-contract';
import { ask } from '../inbox/inboxFixtures';
import { FactoryAskCards } from './FactoryAskCards';

afterEach(cleanup);

const draft = ask('plan', { kind: 'sign_off', source: 'sidecar', harness: 'claude_code',
  session_id: 'plan-session', opened_seq: 7, summary: '# Retry sync',
  handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
    then: { next_agent: 'build', goes_on: null, next_pick: null, send_back_to: 'start_work' } } });
const asks = [draft];

/* Chat stays mounted while Terminal is selected, as on FactoryAgentTab. The
   list receives the same ask object before, during and after each switch. */
function HostedTabs({ answer }: { answer: () => Promise<void> }) {
  const [chat, setChat] = useState(true);
  const [end, setEnd] = useState<HTMLDivElement | null>(null);
  return <>
    <button onClick={() => setChat(true)}>Chat</button>
    <button onClick={() => setChat(false)}>Terminal</button>
    <section aria-label="Ask strip"><FactoryAskCards asks={asks} layout="rows" inAgentView terminalBelow={!chat}
      transcript={{ end: chat ? end : null, ticketStep: true }} onAnswer={answer} onOpenTerminal={() => setChat(false)} /></section>
    <section aria-label="Transcript" hidden={!chat}><div ref={setEnd} /></section>
  </>;
}

it('keeps one Plan sign-off mounted through Chat, Terminal, and a return to Chat', async () => {
  const answer = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  const { container } = render(<HostedTabs answer={answer} />);
  const chat = within(screen.getByRole('region', { name: 'Transcript' }));
  const strip = within(screen.getByRole('region', { name: 'Ask strip' }));
  expect(await chat.findByRole('heading', { name: 'Retry sync' })).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Terminal' }));
  expect(await strip.findByRole('button', { name: 'Start build' })).toBeVisible();
  expect(strip.getByRole('button', { name: /^More actions / })).toBeVisible();
  expect(container.querySelectorAll('[data-factory-ask="plan"]')).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'Chat' }));
  expect(answer).not.toHaveBeenCalled();
  await userEvent.click(await chat.findByRole('button', { name: 'Start build' }));
  const error = (await chat.findByRole('alert')).textContent;
  await userEvent.click(screen.getByRole('button', { name: 'Terminal' }));
  expect(await strip.findByRole('button', { name: /Details/ })).toBeVisible();
  expect(strip.getByRole('button', { name: 'Retry' })).toBeVisible();
  expect(container.querySelectorAll('[data-factory-ask="plan"]')).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'Chat' }));
  expect(await chat.findByRole('heading', { name: 'Retry sync' })).toBeVisible();
  expect(strip.queryByRole('group')).toBeNull();
  expect(container.querySelectorAll('[data-factory-ask="plan"]')).toHaveLength(1);
  expect(chat.getByRole('alert')).toHaveTextContent(error!);
  await userEvent.click(chat.getByRole('button', { name: 'Start build' }));
  const expected = ['plan', { decision: 'sign_off', opened_seq: 7 }];
  expect(answer.mock.calls).toEqual([expected, expected]);
});

it.each([
  ['empty', ''],
  ['over-limit', 'x'.repeat(PLAN_NOTE_MAX_CHARS + 1)],
])('lets Terminal edit an %s Plan revision from Chat and keeps the correction on return', async (_state, draftNote) => {
  const answer = vi.fn().mockResolvedValue(undefined);
  render(<HostedTabs answer={answer} />);
  const chat = within(screen.getByRole('region', { name: 'Transcript' }));
  const strip = within(screen.getByRole('region', { name: 'Ask strip' }));
  await userEvent.click(await chat.findByRole('button', { name: 'Send back to Plan' }));
  const field = chat.getByRole('textbox', { name: 'Note for Plan’s new run' });
  fireEvent.change(field, { target: { value: draftNote } });
  expect(chat.getByRole('button', { name: 'Run Plan again' })).toBeDisabled();

  await userEvent.click(screen.getByRole('button', { name: 'Terminal' }));
  const trigger = await strip.findByRole('button', { name: 'Send back to Plan' });
  expect(trigger).toBeEnabled();
  await userEvent.click(trigger);
  const editor = within(await screen.findByRole('dialog', { name: 'Note for Plan’s new run' }));
  const input = editor.getByRole('textbox', { name: 'Note for Plan’s new run' });
  expect(input).toHaveValue(draftNote);
  expect(editor.getByRole('button', { name: 'Run Plan again' })).toBeDisabled();

  const correction = 'Cover offline retries.';
  fireEvent.change(input, { target: { value: correction } });
  expect(editor.getByRole('button', { name: 'Run Plan again' })).toBeEnabled();
  await userEvent.keyboard('{Escape}');
  await userEvent.click(screen.getByRole('button', { name: 'Chat' }));
  expect(await chat.findByRole('textbox', { name: 'Note for Plan’s new run' })).toHaveValue(correction);
  expect(answer).not.toHaveBeenCalled();
  await userEvent.click(chat.getByRole('button', { name: 'Run Plan again' }));
  expect(answer).toHaveBeenCalledExactlyOnceWith('plan', { decision: 'send_back', opened_seq: 7, note: correction });
});
