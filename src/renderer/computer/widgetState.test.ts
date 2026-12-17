import { describe, expect, it } from 'vitest';
import { INITIAL_WIDGET, widgetReducer, type WidgetAction, type WidgetModel } from './widgetState';

const run = (actions: WidgetAction[], from: WidgetModel = INITIAL_WIDGET) => actions.reduce(widgetReducer, from);
const confirm = { id: 'c-1', summary: 'Send?', detail: '', countdownS: 10, at: null };

describe('the widget state machine', () => {
  it('listens while the key is held, and thinks once it is let go with words', () => {
    let s = run([{ type: 'talk_down' }]);
    expect(s.phase).toBe('listening');
    s = run([{ type: 'transcript', text: 'reply to Ana' }, { type: 'talk_up' }], s);
    expect(s).toMatchObject({ phase: 'thinking', transcript: 'reply to Ana' });
  });

  it('goes back to idle when the key is let go with nothing said', () => {
    expect(run([{ type: 'talk_down' }, { type: 'talk_up' }]).phase).toBe('idle');
  });

  it('streams the answer, works, and finishes', () => {
    const s = run([{ type: 'submit', text: 'open Safari' }, { type: 'chunk', text: 'Opening ' }, { type: 'chunk', text: 'Safari.' }]);
    expect(s).toMatchObject({ phase: 'working', answer: 'Opening Safari.' });
    expect(run([{ type: 'done' }], s).phase).toBe('done');
    expect(run([{ type: 'done' }, { type: 'settle' }], s).phase).toBe('idle');
  });

  it('follows main\'s state and preview', () => {
    let s = run([{ type: 'event', event: { kind: 'state', state: 'working', label: 'Clicking Reply…' } }]);
    expect(s).toMatchObject({ phase: 'working', label: 'Clicking Reply…' });
    s = run([{ type: 'event', event: { kind: 'preview', x: 10, y: 20, label: 'Reply' } }], s);
    expect(s.preview).toEqual({ x: 10, y: 20, label: 'Reply' });
    expect(run([{ type: 'event', event: { kind: 'cancel_preview' } }], s).preview).toBeNull();
  });

  it('waits on the confirm pill and leaves it only for its own id', () => {
    let s = run([{ type: 'event', event: { kind: 'state', state: 'working', label: '' } }, { type: 'event', event: { kind: 'confirm', confirm } }]);
    expect(s).toMatchObject({ phase: 'waiting', confirm });
    expect(run([{ type: 'event', event: { kind: 'confirm_closed', id: 'c-2' } }], s).confirm).toEqual(confirm);
    s = run([{ type: 'event', event: { kind: 'confirm_closed', id: 'c-1' } }], s);
    expect(s).toMatchObject({ phase: 'working', confirm: null });
  });

  it('ignores the talk key and the typed field while a confirm is open', () => {
    const s = run([{ type: 'event', event: { kind: 'confirm', confirm } }]);
    expect(run([{ type: 'talk_down' }], s)).toBe(s);
    expect(run([{ type: 'type_open' }], s)).toBe(s);
  });

  it('stops: clears the confirm and the preview, and counts the stop', () => {
    const s = run([{ type: 'event', event: { kind: 'confirm', confirm } }, { type: 'event', event: { kind: 'stop' } }]);
    expect(s).toMatchObject({ phase: 'stopped', confirm: null, preview: null, stops: 1 });
    expect(run([{ type: 'done' }], s).phase).toBe('stopped');
  });

  it('shows an error and settles from it', () => {
    const s = run([{ type: 'failed', message: 'nope' }]);
    expect(s).toMatchObject({ phase: 'error', error: 'nope' });
    expect(run([{ type: 'settle' }], s)).toMatchObject({ phase: 'idle', error: '' });
  });

  it('opens the typed field from the tray', () => {
    expect(run([{ type: 'event', event: { kind: 'type' } }]).typing).toBe(true);
  });
});
