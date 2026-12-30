# Shared co-editing examples (copy)

What two people's edits of one doc come to. The editor (`components/doc/coedit/`) and cowork-server (`cowork/docs/text_ot.py`, `steps.py`) must give the same text and the same blocks, or an editor's copy drifts from the saved doc.

- `merge_examples.json`: two edits of one text, or two changes of one doc's blocks, and the result of either order. A byte-identical copy of cowork-server's `tests/data/doc_merge_examples.json`.
- `doc_edits.json`: edits as the server recorded them in its log, with the doc before and after. A byte-identical copy of `tests/data/doc_edits.json`.

Change both files together, in the PRs that change either side, and pin the new sha256 in `components/doc/coedit/textEdit.test.js`.
