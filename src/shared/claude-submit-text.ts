import { createHash } from 'node:crypto';

/*
 * A prompt's text as Claude Code 2.1.337 submits it, and the digest desktop
 * main and the sidecar compare a prompt by. Desktop main digests the line it
 * saw the user type before an Enter, and the sidecar digests each prompt the
 * writer's hooks reported (TraySendAnswer.recent_prompts), so equal digests
 * show the Enter submitted that line. cowork-server's
 * cowork/factory/tray_message.py mirrors both as submitted_text and
 * prompt_digest, and both repositories test the same vectors.
 *
 * The removal reads no unassigned (Cn) category: desktop main's Electron, the
 * vitest Node and the sidecar's Python each carry another Unicode version, so
 * such a rule would make their digests differ on newer characters. Claude
 * Code's own strip at submit checks no category either.
 *
 * This module imports nothing from Electron.
 */

/* A high surrogate with no low one after it, or a low one with no high one
   before it. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/* Each CR LF, and each CR, VT, FF, NEL, U+2028 and U+2029, becomes a line feed. */
const LINE_BREAKS = /\r\n|[\r\v\f\u0085\u2028\u2029]/gu;
/* Every control character but tab and line feed, every format and
   private-use code point, and the characters that show as blank or nothing.
   Claude Code keeps a zero-width joiner or a variation selector inside an
   emoji; removing it on both sides still compares equal. The class removes
   each mark it lists alone, so no sequence can split. */
/* eslint-disable-next-line no-misleading-character-class */
const REMOVED = new RegExp('(?![\\n\\t])[\\p{Cc}\\p{Cf}\\p{Co}'
  + '\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180F\\u200B-\\u200F\\u202A-\\u202E'
  + '\\u2060-\\u206F\\u2800\\u3164\\uFE00-\\uFE0F\\uFEFF\\uFFA0\\uFFF0-\\uFFFB\\u{1107F}\\u{13430}-\\u{1343F}'
  + '\\u{16FE4}\\u{1BCA0}-\\u{1BCA3}\\u{1D173}-\\u{1D17A}\\u{E0000}-\\u{E0FFF}]', 'gu');
/* The spaces and line feeds at either end, which a digest leaves out. */
const ENDS = /^[ \n]+|[ \n]+$/g;

/* `text` with each lone surrogate as U+FFFD, as Claude Code's well-formed
   copy of the text has it. */
export function withLoneSurrogatesReplaced(text: string): string {
  return text.replace(LONE_SURROGATE, '\uFFFD');
}

/* `text` as Claude Code submits it, or with more removed. A lone surrogate
   becomes U+FFFD (withLoneSurrogatesReplaced). */
export function submittedText(text: string): string {
  return withLoneSurrogatesReplaced(text).replace(LINE_BREAKS, '\n').replace(REMOVED, '');
}

/* The lowercase hex SHA-256 of the UTF-8 bytes of `text` as Claude Code
   submits it, with each tab read as a space and the spaces and line feeds at
   both ends left out. */
export function promptDigest(text: string): string {
  const submitted = submittedText(text).replaceAll('\t', ' ').replace(ENDS, '');
  return createHash('sha256').update(submitted, 'utf8').digest('hex');
}
