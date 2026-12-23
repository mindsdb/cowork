/* The text of `?editor=caret-board`, Sync retries: two things to fix before
   review, the findings page board WI-Edit-A1-Caret draws in Edit with the
   caret at the end of the "Where it stands" paragraph. Its "Needs your word"
   section holds two items the user answered and one open item, in the
   syntax needsYourWord.ts reads, and the findings skill's closing line.
   editor-pages.ts serves it, and library-caret-board.spec.ts captures it
   beside the board. */

export const CARET_BOARD_TITLE = 'Sync retries: two things to fix before review';

/* The "Where it stands" paragraph, whose end the capture clicks. */
export const WHERE_IT_STANDS = 'It is confirmed that the repository has no sync or retry code on `main` at `b543c8d`. '
  + 'The retry behavior itself is still undecided: the logging, the backoff shape and which errors retry, '
  + 'and how long the job waits in all';

export const CARET_BOARD_BODY = [
  'You asked: Write one Findings page on sync-job retries with three open questions, then wait for the answers.',
  '## What I found',
  'The fixture repository mindsdb/factory-sample has no sync job yet. Its tracked files are `notes.py`, `sample.py` '
    + 'and the `reading_time/` package, and none of them mention sync or retry. So nobody has settled how the retries '
    + 'should behave, and the open choices below need your answer before anyone writes code.',
  '## Where it stands',
  WHERE_IT_STANDS,
  '## What I recommend',
  'Answer the three questions below. A later work item can then build the retry to match your answers.',
  '## Needs your word',
  [
    '- [q1] Should each try log its wait?',
    '  **Answer (user):** Yes, one line per try.',
    '- [q2] Should the third try wait longer than the second?',
    '  **Answer (user):** Yes: 2 s, then 4 s, then 8 s.',
    '- [q3] Should a 404 retry too?',
  ].join('\n'),
  'Each of these waits on you in the Inbox, and your answer is written back here.',
  '## How I checked',
  [
    '- I listed the tracked files with `git ls-files`, and none of them is a sync job.',
    '- I fetched `origin/main` and confirmed that the work item’s branch sits at `b543c8d` with no commits of its own.',
  ].join('\n'),
].join('\n\n') + '\n';
