import { describe, expect, it } from 'vitest';
import {
  artifactDeckExports, deckCopyOutcome, deckCopyPrompt, isAgentDeckExport,
  currentEarlierCopy, driveCannotConnect, parseDeckCopyPrompt,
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
