import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TraySendRow } from '../../../../shared/factory-contract';
import { factoryTray } from '../../../platform/host';
import { readComposerDraft, resetComposerDrafts, writeComposerDraft } from '../../code/composerDrafts';
import { clearDraft, getDraft, setDraft } from '../../lib/draftStore';
import {
  bindTrayReopenDraft, composerTextChanged, draftToReplace, reopenDraftText, reopenSendFailure, resetTrayReopenDrafts, sendTrayReopenDraft, trayReopenDraft,
  type TrayReopenDraft,
} from './trayReopenDrafts';

const NOTES = '> the intro\n\nWhy two passes?\n\n[Line 12](library:pg#L12)';
const BOUND: Omit<TrayReopenDraft, 'serial'> = { sessionId: 'engine-12', sendId: 'ts_1', pageId: 'pg', noteCount: 1, harness: 'codex_engine', text: NOTES };

afterEach(() => {
  resetTrayReopenDrafts();
  resetComposerDrafts();
  vi.restoreAllMocks();
});

describe("a Proposed send's notes bound to its writer's composer", () => {
  it("puts the notes in a Codex · MindsHub composer's draft in place of its text and attachments, then binds them", () => {
    writeComposerDraft('engine-12', { prompt: 'an older draft', attachments: [{ kind: 'file', path: '/a.txt' } as never], taskMode: 'plan' });
    bindTrayReopenDraft(BOUND);
    expect(readComposerDraft('engine-12')).toEqual({ prompt: NOTES, attachments: [], taskMode: 'plan' });
    expect(trayReopenDraft('engine-12')).toMatchObject({ ...BOUND, serial: expect.any(Number) });
  });

  it("asks before the notes replace a composer's own text or files, and not for an empty composer, the notes themselves or space", () => {
    expect(draftToReplace('engine-12', 'codex_engine', NOTES)).toBeNull();
    writeComposerDraft('engine-12', { prompt: `  ${NOTES}\n`, attachments: [] });
    expect(draftToReplace('engine-12', 'codex_engine', NOTES)).toBeNull();
    writeComposerDraft('engine-12', { prompt: 'my own words', attachments: [] });
    expect(draftToReplace('engine-12', 'codex_engine', NOTES)).toBe('message');
    writeComposerDraft('engine-12', { prompt: '', attachments: [{ kind: 'file', path: '/a.txt' } as never] });
    expect(draftToReplace('engine-12', 'codex_engine', NOTES)).toBe('files');
    expect(draftToReplace('anton-3', 'anton', NOTES)).toBeNull();
    setDraft('anton-3', NOTES);
    expect(draftToReplace('anton-3', 'anton', NOTES)).toBeNull();
    setDraft('anton-3', 'my own words');
    expect(draftToReplace('anton-3', 'anton', NOTES)).toBe('message');
    clearDraft('anton-3');
  });

  it("puts the notes in an Anton composer's window draft, and counts each binding for the composer's prefill", () => {
    bindTrayReopenDraft({ ...BOUND, sessionId: 'anton-1', harness: 'anton' });
    expect(getDraft('anton-1')).toBe(NOTES);
    const first = trayReopenDraft('anton-1')!.serial;
    bindTrayReopenDraft({ ...BOUND, sessionId: 'anton-1', harness: 'anton', sendId: 'ts_2' });
    expect(trayReopenDraft('anton-1')).toMatchObject({ sendId: 'ts_2', serial: first + 1 });
  });

  it('unbinds the notes once the composer holds other words, and keeps them for an empty composer or the space around them', () => {
    bindTrayReopenDraft(BOUND);
    composerTextChanged('engine-12', '');
    composerTextChanged('engine-12', `\n${NOTES}  `);
    expect(trayReopenDraft('engine-12')).not.toBeNull();
    composerTextChanged('engine-12', `${NOTES} and one more thing`);
    expect(trayReopenDraft('engine-12')).toBeNull();
  });

  it('sends the bound notes through the reopen send route, unbinding them once they went or were refused for good', async () => {
    const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({ kind: 'typed', sendId: 'ts_1', agentName: 'start-work-12', state: 'read' });
    bindTrayReopenDraft(BOUND);
    expect(await sendTrayReopenDraft(trayReopenDraft('engine-12')!)).toMatchObject({ kind: 'typed' });
    expect(reopenSend).toHaveBeenCalledExactlyOnceWith({ harness: 'codex_engine', sendId: 'ts_1', sessionId: 'engine-12', pageId: 'pg', noteCount: 1 });
    expect(trayReopenDraft('engine-12')).toBeNull();
    bindTrayReopenDraft(BOUND);
    reopenSend.mockResolvedValueOnce({ kind: 'reopen_refused', reason: 'go_used' });
    await sendTrayReopenDraft(trayReopenDraft('engine-12')!);
    expect(trayReopenDraft('engine-12')).toBeNull();
  });

  it("keeps the notes bound for the next Send when the send didn't go or desktop main threw", async () => {
    const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValueOnce({ kind: 'failed', failure: 'unavailable' });
    bindTrayReopenDraft(BOUND);
    expect(await sendTrayReopenDraft(trayReopenDraft('engine-12')!)).toEqual({ kind: 'failed', failure: 'unavailable' });
    reopenSend.mockRejectedValueOnce(new Error('gone'));
    expect(await sendTrayReopenDraft(trayReopenDraft('engine-12')!)).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(trayReopenDraft('engine-12')).not.toBeNull();
  });

  it('names the words for a send that did not reach the writer, and none for one that went', () => {
    expect(reopenSendFailure({ kind: 'queued', sendId: 'ts_1', agentName: 'a', reason: 'needs_you' })).toBeNull();
    expect(reopenSendFailure({ kind: 'already_retried' })).toBeNull();
    expect(reopenSendFailure({ kind: 'returned', sendId: 'ts_1', agentName: 'a', reason: 'stale_passage', staleNoteIds: [] })).toBe('reopenReturned');
    expect(reopenSendFailure({ kind: 'reopen_refused', reason: 'branch_not_held' })).toBe('reopenRefused');
    expect(reopenSendFailure({ kind: 'not_retryable' })).toBe('reopenRefused');
    expect(reopenSendFailure({ kind: 'failed', failure: 'unavailable' })).toBe('reopenFailed');
  });

  it("shows the send's typed message when the row keeps it, and else its notes as Markdown", () => {
    const row = {
      page_id: 'pg', sent_message: null,
      sent_notes: [{ note_id: 'n1', page_id: 'pg', line: 12, note: 'Why two passes?', anchor: { quote: 'the intro', end_quote: null } }],
    } as unknown as TraySendRow;
    expect(reopenDraftText(row, line => `Line ${line}`)).toBe(NOTES);
    expect(reopenDraftText({ ...row, sent_message: 'Notes on the intro' }, line => `Line ${line}`)).toBe('Notes on the intro');
  });
});
