/*
 * The server's widget rows (cowork-server #1485 draft.14, tier_followups.jsonl tf_35..tf_44, mirrored in
 * recorded/widget_intents.jsonl): main's local widget commands read each the way the server's rule does, so a widget
 * request is the widget tools on either side, and a request for new work is neither.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nameWords, widgetIntent } from '../../../src/main/voice-widgets';

interface Row { id: string; say: string; want: null | { op: string; title?: string; all?: boolean; to?: string; desktop?: number } }
const ROWS: Row[] = readFileSync(join(__dirname, '../recorded/widget_intents.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row);

describe("the server's widget rows, read by main's widget commands", () => {
  it('has the ten rows', () => expect(ROWS.map((r) => r.id)).toEqual(['tf_35', 'tf_36', 'tf_37', 'tf_38', 'tf_39', 'tf_40', 'tf_41', 'tf_42', 'tf_43', 'tf_44']));
  it.each(ROWS.map((r) => [r.id, r.say, r] as const))('%s "%s"', (_id, say, row) => {
    const got = widgetIntent(say);
    if (row.want === null) { expect(got).toBeNull(); return; }
    expect(got).not.toBeNull();
    const { title, ...rest } = row.want;
    expect(got).toMatchObject(rest);
    // The title is the person's words for it; main matches by their meaningful words.
    expect(got!.name).toBe(title ? nameWords(title).join(' ') : '');
  });
});
