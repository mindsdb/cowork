import { describe, expect, it } from 'vitest';
import { notUploadedSentence } from './projectUploads';

describe('notUploadedSentence', () => {
  it('names each file the server answered ok: false for', () => {
    const response = {
      results: [
        { name: 'quarterly.csv', ok: true, size: 12 },
        { name: '.env', ok: false, error: 'invalid filename' },
        { name: 'notes.md', ok: false, error: 'File write failed' },
      ],
    };

    expect(notUploadedSentence(response)).toBe('Files not uploaded: .env, notes.md.');
  });

  it("shows the server's own sentence for a file it refused, and names the others", () => {
    const refusal = "evil.pdf can't be uploaded: it isn't a valid .pdf file.";
    const response = {
      results: [
        { name: 'notes.md', ok: true, size: 12 },
        { name: 'evil.pdf', ok: false, error: refusal },
        { name: '.env', ok: false, error: 'invalid filename' },
        { name: 'gone.txt', ok: false },
      ],
    };

    expect(notUploadedSentence(response)).toBe(`Files not uploaded: .env, gone.txt. ${refusal}`);
  });

  it('says nothing when the server saved every file', () => {
    expect(notUploadedSentence({ results: [{ name: 'quarterly.csv', ok: true, size: 12 }] })).toBe('');
    expect(notUploadedSentence({ results: [] })).toBe('');
  });

  it('says nothing for an answer without a result list', () => {
    expect(notUploadedSentence(undefined)).toBe('');
    expect(notUploadedSentence({})).toBe('');
    expect(notUploadedSentence({ results: 'not a list' })).toBe('');
  });
});
