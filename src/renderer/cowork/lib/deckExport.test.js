import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  artifactDeckExports, deckCopyOutcome, deckCopyPrompt, isAgentDeckExport,
  currentEarlierCopy, driveCannotConnect, parseDeckCopyPrompt,
  deckCopiesSnapshot, deckCopyIsCurrent, deckRowState, readDeckCopies, settleDeckCopy, subscribeDeckCopies,
  updateDeckCopies, writeDeckCopies,
} from './deckExport';

const user = (content) => ({ role: 'user', content });
const reply = (...steps) => ({ role: 'assistant', content: 'ok', steps });
const made = (ext, extra = {}) => ({ badge: 'Artifact', data: { ext, slug: `deck-${ext}`, ...extra } });

describe('artifactDeckExports', () => {
  it('prefers the workspace list, which rechecks who may run a turn', () => {
    expect(artifactDeckExports(
      { capabilities: { deckExports: ['pdf'] } },
      { capabilities: { deckExports: ['pdf', 'pptx', 'google-slides'] } },
    )).toEqual(['pdf']);
  });

  it('falls back to the card and drops formats this build has no label for', () => {
    expect(artifactDeckExports(null, { capabilities: { deckExports: ['pdf', 'keynote', 'pptx'] } }))
      .toEqual(['pdf', 'pptx']);
  });

  it('offers nothing on an older server that sends no list', () => {
    expect(artifactDeckExports({ capabilities: { exportFormats: ['docx'] } }, { capabilities: {} })).toEqual([]);
  });
});

describe('deckCopyPrompt', () => {
  it('asks for a faithful copy, naming the deck by slug', () => {
    const prompt = deckCopyPrompt({ slug: 'retro-1a2b3c4d', title: 'Retro' }, 'pptx');
    expect(prompt).toContain('PowerPoint (.pptx) copy of the web presentation `retro-1a2b3c4d`');
    expect(prompt).toContain('Do not redesign it');
    // The copy turn may not read the presentations skill, and PowerPoint
    // applies shrink-on-overflow only after an edit, so the request itself
    // asks for font sizes that already fit.
    expect(prompt).toContain('lower that text\'s font size until it fits');
  });

  it('asks for Google Slides through a .pptx in Drive', () => {
    const prompt = deckCopyPrompt({ slug: 'retro' }, 'google-slides');
    expect(prompt).toContain('Google Slides copy of the web presentation `retro`');
    expect(prompt).toContain('upload it with the Google Drive connection');
    expect(prompt).toContain('application/vnd.google-apps.presentation');
    expect(prompt).toContain('keep text from overlapping');
  });

  it('marks only the copies as agent work', () => {
    expect(['pdf', 'pptx', 'google-slides'].map(isAgentDeckExport)).toEqual([false, true, true]);
  });
});

describe('deckCopyOutcome', () => {
  const prompt = deckCopyPrompt({ slug: 'retro' }, 'pptx');

  it('is pending until the prompt is in the chat', () => {
    expect(deckCopyOutcome([user('hello'), reply()], prompt, 0)).toEqual({ status: 'pending' });
    expect(deckCopyOutcome(null, prompt, 0)).toEqual({ status: 'pending' });
  });

  it('is ready with the last .pptx the turn produced', () => {
    const out = deckCopyOutcome([user(prompt), reply(made('html'), made('.PPTX', { title: 'Retro' }))], prompt, 0);
    expect(out.status).toBe('ready');
    expect(out.card).toMatchObject({ slug: 'deck-.PPTX', title: 'Retro' });
  });

  it('is ready with the card of an earlier copy the turn changed', () => {
    const chat = [user(prompt), reply(made('pptx', { title: 'Retro (PowerPoint)' })), user(prompt), reply(made('pptx', { title: 'Retro (PowerPoint)' }))];
    expect(deckCopyOutcome(chat, prompt, 1)).toMatchObject({ status: 'ready', card: { title: 'Retro (PowerPoint)' } });
  });

  it('names the earlier copy, in any wording, for a turn that changed no file', () => {
    const older = 'Make an editable PowerPoint (.pptx) copy of the web presentation `retro`: the same slides.';
    const said = { role: 'assistant', content: 'The copy is already up to date.' };
    const out = deckCopyOutcome([user(older), reply(made('pptx', { title: 'Retro (PowerPoint)' })), user(prompt), said], prompt, 0);
    expect(out).toMatchObject({ status: 'done', earlier: { title: 'Retro (PowerPoint)' } });
    expect(out.card).toBeUndefined();
  });

  it('names no earlier copy while the turn waits on a question, after a failure, or for another deck or format', () => {
    const earlier = [user(prompt), reply(made('pptx')), user(prompt)];
    const asking = { role: 'assistant', content: 'Overwrite the existing copy?', steps: [{ badge: 'AskUser', status: 'in_progress', data: {} }] };
    expect(deckCopyOutcome([...earlier, asking], prompt, 1)).toEqual({ status: 'done' });
    expect(deckCopyOutcome([...earlier, { role: 'error', content: 'boom' }], prompt, 1)).toEqual({ status: 'failed' });
    const other = deckCopyPrompt({ slug: 'budget' }, 'pptx');
    const said = { role: 'assistant', content: 'Done.' };
    expect(deckCopyOutcome([user(other), reply(made('pptx')), user(prompt), said], prompt, 0)).toEqual({ status: 'done' });
    const slides = deckCopyPrompt({ slug: 'retro' }, 'google-slides');
    expect(deckCopyOutcome([...earlier.slice(0, 2), user(slides), said], slides, 0)).toEqual({ status: 'done' });
  });

  it('carries the Google Slides link from the reply, rebuilt from its id', () => {
    const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz_012345';
    const said = { role: 'assistant', content: `Here it is: https://docs.google.com/presentation/d/${id}/edit?usp=drivesdk&x=<b>` };
    const out = deckCopyOutcome([user(prompt), reply(made('pptx')), said], prompt, 0);
    expect(out).toMatchObject({ status: 'ready', slidesUrl: `https://docs.google.com/presentation/d/${id}/edit` });
  });

  it('offers no link for any other address in the reply', () => {
    const said = { role: 'assistant', content: 'See https://docs.google.com.evil.example/presentation/d/1AbCdEfGhIjKlMnOpQrStUvWxYz and https://evil.example/?https://docs.google.com/presentation/d/x' };
    const out = deckCopyOutcome([user(prompt), said], prompt, 0);
    expect(out).toEqual({ status: 'done' });
  });

  it('reads only the turn after the newest copy of the prompt', () => {
    const messages = [user(prompt), reply(made('pptx')), user(prompt), { role: 'error', content: 'boom' }];
    expect(deckCopyOutcome(messages, prompt, 1)).toEqual({ status: 'failed' });
    // An earlier copy that the count already saw is not this run.
    expect(deckCopyOutcome(messages.slice(0, 2), prompt, 1)).toEqual({ status: 'pending' });
  });

  it('fails when the chat asks for a model provider instead of answering', () => {
    expect(deckCopyOutcome([user(prompt), { role: 'provider_required' }], prompt, 0)).toEqual({ status: 'failed' });
  });

  it('stops at the next user message', () => {
    const messages = [user(prompt), reply(), user('thanks'), reply(made('pptx'))];
    expect(deckCopyOutcome(messages, prompt, 0)).toEqual({ status: 'done' });
  });

  it('fails when the person stopped the turn before it made a file', () => {
    const stopped = { role: 'assistant', content: 'Stopped.', incompleteReason: 'user_stopped' };
    expect(deckCopyOutcome([user(prompt), stopped], prompt, 0)).toEqual({ status: 'failed' });
  });

  it('keeps the file a turn wrote before it was stopped', () => {
    const stopped = { ...reply(made('pptx')), incompleteReason: 'user_stopped' };
    expect(deckCopyOutcome([user(prompt), stopped], prompt, 0)).toMatchObject({ status: 'ready', card: { slug: 'deck-pptx' } });
  });

  it('fails when the turn ended with no reply and the person wrote again', () => {
    expect(deckCopyOutcome([user(prompt), user('never mind')], prompt, 0)).toEqual({ status: 'failed' });
    // Still running while nothing follows the prompt.
    expect(deckCopyOutcome([user(prompt)], prompt, 0)).toEqual({ status: 'pending', running: true });
  });

  it('is done when the turn ended without a file (Google Slides, or an answer)', () => {
    expect(deckCopyOutcome([user(prompt), reply()], prompt, 0)).toEqual({ status: 'done' });
  });
});

describe('driveCannotConnect', () => {
  it('is true only when Drive has no sign-in set up and nothing connected', () => {
    expect(driveCannotConnect([{ engine: 'google_drive', status: 'needs_config' }])).toBe(true);
    expect(driveCannotConnect([{ engine: 'google_drive', status: 'connected' }])).toBe(false);
    expect(driveCannotConnect([{ engine: 'google_drive', status: 'available' }])).toBe(false);
    expect(driveCannotConnect([{ engine: 'slack', status: 'needs_config' }])).toBe(false);
    expect(driveCannotConnect(null)).toBe(false);
    // A status this build doesn't know keeps Google Slides offered.
    expect(driveCannotConnect([{ engine: 'google_drive', status: 'disabled' }])).toBe(false);
  });
});

describe('parseDeckCopyPrompt', () => {
  it('reads back the request Export sends, for both formats', () => {
    expect(parseDeckCopyPrompt(deckCopyPrompt({ slug: 'retro-1a2b3c4d' }, 'pptx'))).toEqual({ format: 'pptx', slug: 'retro-1a2b3c4d' });
    expect(parseDeckCopyPrompt(deckCopyPrompt({ slug: 'retro-1a2b3c4d' }, 'google-slides'))).toEqual({ format: 'google-slides', slug: 'retro-1a2b3c4d' });
  });

  it('leaves a person\'s own message alone', () => {
    expect(parseDeckCopyPrompt('Make an editable PowerPoint (.pptx) copy of the web presentation `retro`: but redesign it.')).toBeNull();
    expect(parseDeckCopyPrompt('Please make a PowerPoint of my retro deck. Do not redesign it, and do not add or cut anything.')).toBeNull();
    const sent = deckCopyPrompt({ slug: 'retro-1a2b3c4d' }, 'pptx');
    expect(parseDeckCopyPrompt(`${sent} Also add a summary slide.`)).toBeNull();
    expect(parseDeckCopyPrompt(sent.replace('Do not redesign it', 'Redesign it'))).toBeNull();
    expect(parseDeckCopyPrompt(null)).toBeNull();
  });
});

describe('currentEarlierCopy', () => {
  const deck = { slug: 'retro', mtime: 1000 };
  it('gives the copy only when it was written after the deck last changed', () => {
    expect(currentEarlierCopy([deck, { slug: 'retro-pptx', mtime: 1200 }], 'retro', 'retro-pptx')).toMatchObject({ slug: 'retro-pptx' });
    // The same second can't tell which came first.
    expect(currentEarlierCopy([deck, { slug: 'retro-pptx', mtime: 1000 }], 'retro', 'retro-pptx')).toBeNull();
    expect(currentEarlierCopy([deck, { slug: 'retro-pptx', mtime: 900 }], 'retro', 'retro-pptx')).toBeNull();
  });

  it('gives nothing when either is missing or has no time', () => {
    expect(currentEarlierCopy([deck], 'retro', 'retro-pptx')).toBeNull();
    expect(currentEarlierCopy([{ slug: 'retro' }, { slug: 'retro-pptx', mtime: 1200 }], 'retro', 'retro-pptx')).toBeNull();
    expect(currentEarlierCopy(null, 'retro', 'retro-pptx')).toBeNull();
  });
});

describe('kept copies', () => {
  const record = (extra = {}) => ({ format: 'pptx', status: 'running', prompt: 'p', before: 0, startedAt: 1_000, ...extra });
  afterEach(() => window.localStorage.clear());

  it('keeps a deck\'s copies across a reload, and only that deck\'s', () => {
    writeDeckCopies('deck-a', { pptx: record({ chatId: 'c1' }) });
    expect(readDeckCopies('deck-a', 2_000)).toEqual({ pptx: record({ chatId: 'c1' }) });
    expect(readDeckCopies('deck-b', 2_000)).toEqual({});
  });

  it('drops what is unreadable or a month old', () => {
    window.localStorage.setItem('cowork.deckCopies.deck-a', '{not json');
    expect(readDeckCopies('deck-a')).toEqual({});
    writeDeckCopies('deck-a', { pptx: record(), 'google-slides': { format: 'google-slides', status: 'odd', prompt: 'p', startedAt: 1_000 } });
    expect(Object.keys(readDeckCopies('deck-a', 2_000))).toEqual(['pptx']);
    expect(readDeckCopies('deck-a', 1_000 + 31 * 24 * 60 * 60_000)).toEqual({});
  });

  it('removes the entry when no copy is left', () => {
    writeDeckCopies('deck-a', { pptx: record() });
    writeDeckCopies('deck-a', {});
    expect(window.localStorage.getItem('cowork.deckCopies.deck-a')).toBeNull();
  });

  it('tells subscribers, and gives the same snapshot while nothing changed', () => {
    const heard = vi.fn();
    const stop = subscribeDeckCopies(heard);
    updateDeckCopies('deck-a', (copies) => ({ ...copies, pptx: record() }));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(deckCopiesSnapshot('deck-a')).toBe(deckCopiesSnapshot('deck-a'));
    stop();
    updateDeckCopies('deck-a', () => ({}));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('still shows a copy this visit when the browser refuses to keep it', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    try {
      writeDeckCopies('deck-a', { pptx: record({ startedAt: Date.now() }) });
      expect(deckCopiesSnapshot('deck-a').pptx?.status).toBe('running');
    } finally {
      setItem.mockRestore();
      writeDeckCopies('deck-a', {});
    }
  });
});

describe('deckCopyIsCurrent', () => {
  const ready = { format: 'pptx', status: 'ready', prompt: 'p', before: 0, startedAt: 1, finishedAt: 1_300_000, card: { slug: 'copy' } };

  it('is current only while the copy is newer than the deck', () => {
    expect(deckCopyIsCurrent(ready, [{ slug: 'deck', mtime: 1000 }, { slug: 'copy', mtime: 1200 }], 'deck')).toBe(true);
    expect(deckCopyIsCurrent(ready, [{ slug: 'deck', mtime: 1300 }, { slug: 'copy', mtime: 1200 }], 'deck')).toBe(false);
    expect(deckCopyIsCurrent(ready, [{ slug: 'deck', mtime: 1200 }, { slug: 'copy', mtime: 1200 }], 'deck')).toBe(false);
  });

  it('is not current when the copy or the deck is gone, or the list could not be read', () => {
    expect(deckCopyIsCurrent(ready, [{ slug: 'deck', mtime: 1000 }], 'deck')).toBe(false);
    expect(deckCopyIsCurrent(ready, [{ slug: 'copy', mtime: 1200 }], 'deck')).toBe(false);
    expect(deckCopyIsCurrent(ready, null, 'deck')).toBe(false);
  });

  it('judges a Google Slides copy with no file by when it finished', () => {
    const slides = { ...ready, format: 'google-slides', card: null, slidesUrl: 'https://docs.google.com/presentation/d/x/edit' };
    expect(deckCopyIsCurrent(slides, [{ slug: 'deck', mtime: 1000 }], 'deck')).toBe(true);
    expect(deckCopyIsCurrent(slides, [{ slug: 'deck', mtime: 1400 }], 'deck')).toBe(false);
  });
});

describe('deckRowState', () => {
  const base = { making: null, record: null, current: false, driveConnected: true, chatBusy: false };
  const ready = { format: 'pptx', status: 'ready', card: { slug: 'c' } };

  it('reads Make, Making… and, for the other format, After', () => {
    expect(deckRowState({ ...base, format: 'pptx' })).toBe('new');
    expect(deckRowState({ ...base, format: 'pptx', making: 'pptx' })).toBe('making');
    expect(deckRowState({ ...base, format: 'google-slides', making: 'pptx' })).toBe('waiting');
  });

  it('reads Ready only for a current copy with something to open', () => {
    expect(deckRowState({ ...base, format: 'pptx', record: ready, current: true })).toBe('ready');
    expect(deckRowState({ ...base, format: 'pptx', record: ready, current: false })).toBe('new');
    expect(deckRowState({ ...base, format: 'google-slides', record: { ...ready, format: 'google-slides' }, current: true })).toBe('new');
  });

  it('reads Didn\'t finish, Needs Google Drive, and waits for a busy chat', () => {
    expect(deckRowState({ ...base, format: 'pptx', record: { status: 'failed' } })).toBe('failed');
    expect(deckRowState({ ...base, format: 'google-slides', driveConnected: false })).toBe('nodrive');
    expect(deckRowState({ ...base, format: 'pptx', chatBusy: true })).toBe('busy');
  });
});

describe('settleDeckCopy', () => {
  const running = (format) => ({ format, status: 'running', prompt: 'p', before: 0, startedAt: 1 });

  it('keeps a Google Slides copy with its link, and its message', () => {
    const out = settleDeckCopy(running('google-slides'), { status: 'done', slidesUrl: 'https://docs.google.com/presentation/d/x/edit' }, 5);
    expect(out['google-slides']).toMatchObject({ status: 'ready', slidesUrl: 'https://docs.google.com/presentation/d/x/edit', finishedAt: 5 });
    expect(out['google-slides'].result).toMatchObject({ text: 'readyGoogleSlides', tone: 'success', at: 5 });
  });

  it('keeps the PowerPoint a Google Slides copy fell back to as the PowerPoint\'s', () => {
    const out = settleDeckCopy(running('google-slides'), { status: 'ready', card: { slug: 'c' } }, 5);
    expect(out['google-slides']).toMatchObject({ status: 'failed', result: { text: 'slidesNotMade' } });
    expect(out.pptx).toMatchObject({ format: 'pptx', status: 'ready', card: { slug: 'c' }, result: null });
  });

  it('offers Try again on a failure, and points at the chat otherwise', () => {
    expect(settleDeckCopy(running('pptx'), { status: 'failed' }, 5).pptx.result).toMatchObject({ text: 'failed', tone: 'error', retry: 'pptx' });
    expect(settleDeckCopy(running('pptx'), { status: 'done' }, 5).pptx).toMatchObject({ status: 'done', result: { text: 'inChat' } });
  });
});
