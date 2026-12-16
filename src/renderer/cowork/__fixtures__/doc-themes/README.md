# Shared doc themes (copy)

`doc_themes.json` is a byte-identical copy of cowork-server's `tests/fixtures/doc_themes/doc_themes.json`; its README there says what each key pins. The server's copy is the original: change it there first, copy it here byte for byte, and pin the new sha256 in both repos' tests:

- here, `components/doc/docTheme.test.js` (and `docThemeStyle.test.js` reads `scheme` and `tokens.mix`);
- in cowork-server, `tests/test_docs_theme.py` (and `tests/test_docs_page_theme.py` reads `tokens`).

The editor uses `builtins`, `fonts`, `tabs`, `pageWidth`, `widthPresets`, `name` and `nameKey` in `components/doc/docTheme.js`, and `scheme` and `tokens.mix` in `components/doc/docThemeStyle.js`.
