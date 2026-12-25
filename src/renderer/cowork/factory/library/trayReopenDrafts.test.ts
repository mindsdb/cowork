import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TraySendRow } from '../../../../shared/factory-contract';
import { factoryTray } from '../../../platform/host';
import { readComposerDraft, resetComposerDrafts, writeComposerDraft } from '../../code/composerDrafts';
import { clearDraft, getDraft, setDraft } from '../../lib/draftStore';
import {
  bindTrayReopenDraft, composerTextChanged, draftToReplace, forgetTrayReopenDraftsInMemory, releaseTrayReopenDraft, releaseTrayReopenDraftsOfPage,
  reopenDraftText, reopenSendFailure, resetTrayReopenDrafts, sendTrayReopenDraft, trayReopenDraft, type TrayReopenDraft,
} from './trayReopenDrafts';

const NOTES = '> the intro\n\nWhy two passes?\n\n[Line 12](library:pg#L12)';
/* The note the reader found again on version 4 at the Reopen. */
const FOUND = [{ note_id: 'n1', resolved_version: 4, line: 12 }];
const BOUND: Omit<TrayReopenDraft, 'serial'> = {
  sessionId: 'engine-12', sendId: 'ts_1', pageId: 'pg', noteCount: 1, harness: 'codex_engine', text: NOTES, notes: FOUND,
};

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

  it('sends the bound notes through the reopen send route with the notes the reader found again, unbinding them once they went or were refused for good', async () => {
    const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({ kind: 'typed', sendId: 'ts_1', agentName: 'start-work-12', state: 'read' });
    bindTrayReopenDraft(BOUND);
    expect(await sendTrayReopenDraft(trayReopenDraft('engine-12')!)).toMatchObject({ kind: 'typed' });
    expect(reopenSend).toHaveBeenCalledExactlyOnceWith({
      harness: 'codex_engine', sendId: 'ts_1', sessionId: 'engine-12', pageId: 'pg', noteCount: 1, notes: FOUND,
    });
    expect(trayReopenDraft('engine-12')).toBeNull();
    bindTrayReopenDraft(BOUND);
    reopenSend.mockResolvedValueOnce({ kind: 'reopen_refused', reason: 'go_used' });
    await sendTrayReopenDraft(trayReopenDraft('engine-12')!);
    expect(trayReopenDraft('engine-12')).toBeNull();
  });

  it.each(['codex_engine', 'anton'] as const)('removes a %s draft from Chat when the saved checkout is unavailable', async harness => {
    vi.spyOn(factoryTray, 'reopenSend').mockResolvedValueOnce({ kind: 'reopen_refused', reason: 'checkout_unavailable' });
    bindTrayReopenDraft({ ...BOUND, harness });
    await sendTrayReopenDraft(trayReopenDraft(BOUND.sessionId)!);
    expect(trayReopenDraft(BOUND.sessionId)).toBeNull();
    if (harness === 'anton') expect(getDraft(BOUND.sessionId)).toBe('');
    else expect(readComposerDraft(BOUND.sessionId)).toBeUndefined();
  });

  it("keeps the notes bound for the next Send when the send didn't go or desktop main threw", async () => {
    const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValueOnce({ kind: 'failed', failure: 'unavailable' });
    bindTrayReopenDraft(BOUND);
    expect(await sendTrayReopenDraft(trayReopenDraft('engine-12')!)).toEqual({ kind: 'failed', failure: 'unavailable' });
    reopenSend.mockRejectedValueOnce(new Error('gone'));
    expect(await sendTrayReopenDraft(trayReopenDraft('engine-12')!)).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(trayReopenDraft('engine-12')).not.toBeNull();
  });

  /* The sidecar refuses a skill it can't pin before it writes anything, so
     the go stays unused, and the next Send after the fix goes through the
     reopen send route again. */
  it.each(['skill_unavailable', 'team_sources_unreadable'] as const)('keeps the notes bound after a %s refusal', async (reason) => {
    vi.spyOn(factoryTray, 'reopenSend').mockResolvedValueOnce({ kind: 'reopen_refused', reason });
    bindTrayReopenDraft(BOUND);
    expect(await sendTrayReopenDraft(trayReopenDraft('engine-12')!)).toEqual({ kind: 'reopen_refused', reason });
    expect(trayReopenDraft('engine-12')).toMatchObject({ sendId: 'ts_1' });
  });

  it('names the words for a send that did not reach the writer, and none for one that went', () => {
    expect(reopenSendFailure({ kind: 'queued', sendId: 'ts_1', agentName: 'a', reason: 'needs_you' })).toBeNull();
    expect(reopenSendFailure({ kind: 'already_retried' })).toBeNull();
    expect(reopenSendFailure({ kind: 'returned', sendId: 'ts_1', agentName: 'a', reason: 'stale_passage', staleNoteIds: [] })).toBe('reopenReturned');
    expect(reopenSendFailure({ kind: 'reopen_refused', reason: 'checkout_unavailable' })).toBe('reopenOffAlone.checkout_unavailable');
    expect(reopenSendFailure({ kind: 'reopen_refused', reason: 'branch_not_held' })).toBe('reopenRefused');
    expect(reopenSendFailure({ kind: 'reopen_refused', reason: 'skill_unavailable' })).toBe('reopenSkillUnavailable');
    expect(reopenSendFailure({ kind: 'reopen_refused', reason: 'team_sources_unreadable' })).toBe('reopenTeamSourcesUnreadable');
    expect(reopenSendFailure({ kind: 'not_retryable' })).toBe('reopenRefused');
    expect(reopenSendFailure({ kind: 'failed', failure: 'unavailable' })).toBe('reopenFailed');
  });

  it("shows the message the sidecar says the Send delivers, over the typed message, and else the send's notes as Markdown", () => {
    const row = {
      page_id: 'pg', sent_message: null,
      sent_notes: [{ note_id: 'n1', page_id: 'pg', line: 12, note: 'Why two passes?', anchor: { quote: 'the intro', end_quote: null } }],
    } as unknown as TraySendRow;
    expect(reopenDraftText(row, line => `Line ${line}`)).toBe(NOTES);
    expect(reopenDraftText({ ...row, sent_message: 'Notes on the intro' }, line => `Line ${line}`)).toBe(NOTES);
    const delivered = 'Notes on the intro (ts_1):\n> the intro\n\nReply with one start line.';
    expect(reopenDraftText({ ...row, sent_message: 'Notes on the intro', reopen_message: delivered }, line => `Line ${line}`)).toBe(delivered);
  });

  it("releases the notes once the send left the reopen, taking them out of a composer that still holds them as placed", () => {
    bindTrayReopenDraft(BOUND);
    releaseTrayReopenDraft('engine-12', 'ts_2');
    expect(trayReopenDraft('engine-12')).toMatchObject({ sendId: 'ts_1' });
    releaseTrayReopenDraft('engine-12', 'ts_1');
    expect(trayReopenDraft('engine-12')).toBeNull();
    expect(readComposerDraft('engine-12')?.prompt ?? '').toBe('');

    bindTrayReopenDraft({ ...BOUND, sessionId: 'anton-1', harness: 'anton' });
    releaseTrayReopenDraft('anton-1', 'ts_1');
    expect(trayReopenDraft('anton-1')).toBeNull();
    expect(getDraft('anton-1')).toBe('');

    /* A composer the user typed into since keeps its words. */
    bindTrayReopenDraft({ ...BOUND, sessionId: 'anton-2', harness: 'anton' });
    setDraft('anton-2', 'my own words');
    releaseTrayReopenDraft('anton-2', 'ts_1');
    expect(trayReopenDraft('anton-2')).toBeNull();
    expect(getDraft('anton-2')).toBe('my own words');
    clearDraft('anton-2');
  });

  it("releases each binding of the page whose send a sends read doesn't list as Proposed, whichever session the read names", () => {
    const row = (send_id: string, state: TraySendRow['state'], session_id = 'coord-1') => ({ send_id, state, session_id }) as TraySendRow;
    bindTrayReopenDraft(BOUND);
    bindTrayReopenDraft({ ...BOUND, sessionId: 'anton-1', sendId: 'ts_2', harness: 'anton' });
    bindTrayReopenDraft({ ...BOUND, sessionId: 'anton-2', sendId: 'ts_3', pageId: 'other', harness: 'anton' });
    releaseTrayReopenDraftsOfPage('pg', [row('ts_1', 'proposed', 'engine-12'), row('ts_2', 'proposed', 'anton-1')]);
    expect([trayReopenDraft('engine-12')?.sendId, trayReopenDraft('anton-1')?.sendId]).toEqual(['ts_1', 'ts_2']);

    /* ts_1 moved to the coordinator's session, and ts_2 came back with a return the Sent tab doesn't list. */
    releaseTrayReopenDraftsOfPage('pg', [row('ts_1', 'queued')]);
    expect(trayReopenDraft('engine-12')).toBeNull();
    expect(readComposerDraft('engine-12')?.prompt ?? '').toBe('');
    expect(trayReopenDraft('anton-1')).toBeNull();
    expect(getDraft('anton-1')).toBe('');
    /* A binding of another page waits for that page's read. */
    expect(trayReopenDraft('anton-2')).toMatchObject({ sendId: 'ts_3' });
    clearDraft('anton-2');
  });

  it("releases a binding the draft store kept, after a reload, on the first read of its page's sends", () => {
    bindTrayReopenDraft(BOUND);
    forgetTrayReopenDraftsInMemory();
    releaseTrayReopenDraftsOfPage('pg', []);
    expect(trayReopenDraft('engine-12')).toBeNull();
    expect(readComposerDraft('engine-12')?.prompt ?? '').toBe('');
    forgetTrayReopenDraftsInMemory();
    expect(trayReopenDraft('engine-12')).toBeNull();
  });

  it("takes the notes out of the composer when the sidecar returned the send to the tray", async () => {
    vi.spyOn(factoryTray, 'reopenSend').mockResolvedValueOnce({
      kind: 'returned', sendId: 'ts_1', agentName: 'start-work-12', reason: 'stale_passage', staleNoteIds: ['n1'],
    });
    bindTrayReopenDraft(BOUND);
    await sendTrayReopenDraft(trayReopenDraft('engine-12')!);
    expect(trayReopenDraft('engine-12')).toBeNull();
    expect(readComposerDraft('engine-12')?.prompt ?? '').toBe('');
  });

  it("reads a binding back from the window's draft store after a reload, and forgets it once unbound", () => {
    bindTrayReopenDraft(BOUND);
    forgetTrayReopenDraftsInMemory();
    expect(trayReopenDraft('engine-12')).toEqual({ ...BOUND, serial: expect.any(Number) });
    forgetTrayReopenDraftsInMemory();
    composerTextChanged('engine-12', 'other words');
    forgetTrayReopenDraftsInMemory();
    expect(trayReopenDraft('engine-12')).toBeNull();
  });

  it('reads no binding the draft store holds out of shape, and keeps the ones it can read', () => {
    const stored = (...bindings: unknown[]) => {
      setDraft('trayReopenDrafts', JSON.stringify(bindings));
      forgetTrayReopenDraftsInMemory();
    };
    stored({ ...BOUND, harness: 'claude_code' }, { ...BOUND, sessionId: 'anton-1', harness: 'anton' });
    expect(trayReopenDraft('engine-12')).toBeNull();
    expect(trayReopenDraft('anton-1')).toMatchObject({ sendId: 'ts_1', harness: 'anton' });
    stored({ ...BOUND, notes: [{ note_id: 'n1', resolved_version: 0, line: 12 }] });
    expect(trayReopenDraft('engine-12')).toBeNull();
    stored({ ...BOUND, sessionId: '' });
    expect(trayReopenDraft('')).toBeNull();
    setDraft('trayReopenDrafts', '{not json');
    forgetTrayReopenDraftsInMemory();
    expect(trayReopenDraft('engine-12')).toBeNull();
    setDraft('trayReopenDrafts', JSON.stringify(BOUND));
    forgetTrayReopenDraftsInMemory();
    expect(trayReopenDraft('engine-12')).toBeNull();
  });
});
