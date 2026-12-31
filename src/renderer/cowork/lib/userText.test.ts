import { describe, expect, it } from 'vitest';
import { parseUserText } from './userText';

describe('parseUserText', () => {
  it('takes a verbatim text out of its code block', () => {
    expect(parseUserText('```text\na/\n  b/\n```')).toEqual({ note: '', text: 'a/\n  b/', verbatim: true });
    expect(parseUserText('`````text\n```\nx\n````\n`````')).toEqual({ note: '', text: '```\nx\n````', verbatim: true });
  });

  it('keeps markdown as it is, with code blocks of its own too', () => {
    const two = '```text\na\n```\n\n**b**\n\n```text\nc\n```';
    expect(parseUserText('| a |\n| - |')).toEqual({ note: '', text: '| a |\n| - |', verbatim: false });
    expect(parseUserText(two)).toEqual({ note: '', text: two, verbatim: false });
  });

  it('sets the sentence on a cut apart from the text', () => {
    const note = 'Showing the first 50,000 of 120,000 characters.';
    expect(parseUserText(`${note}\n\n\`\`\`text\na\n\`\`\``)).toEqual({ note, text: 'a', verbatim: true });
    expect(parseUserText(`${note}\n\n**a**`)).toEqual({ note, text: '**a**', verbatim: false });
  });
});
