// The text a page's scripts write onto it (a deck that builds its slides from
// a list of titles, or from HTML in a template string), for Live edit's Edit
// text: the editor edits text it can find in the source, and text a script
// puts on the page is in the source only inside the script's string literals.
//
// scanStringLiterals finds those literals in a script's code; decodeLiteral
// reads one the way JavaScript does; escapeForLiteral writes text back into
// one so the script still parses and shows exactly that text.

const REGEX_BEFORE = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_KEYWORDS = /(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;

/**
 * The string literals in `code`, each as `{ start, end, quote, raw, whole }`:
 * the offsets of its content (inside the quotes), its quote character, its
 * content as written, and whether that is all of the literal. A template literal gives one entry per static piece,
 * between its `${…}` holes; the code in a hole is scanned too.
 *
 * Comments and regular expression literals are skipped. When the code ends
 * inside a literal or a comment (it doesn't parse), what was found up to
 * there is returned.
 */
export function scanStringLiterals(code) {
  const text = String(code || '');
  const out = [];
  let i = 0;
  let last = ''; // the last significant character, to tell a regex from a division
  let lastWord = '';
  // One entry per open template literal: the brace depth inside its current hole.
  const holes = [];

  const readQuoted = (quote) => {
    const start = i + 1;
    let j = start;
    while (j < text.length) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === quote) break;
      if (c === '\n' || c === '\r') return null; // an unterminated string
      j += 1;
    }
    if (j >= text.length) return null;
    out.push({ start, end: j, quote, raw: text.slice(start, j), whole: true });
    i = j + 1;
    return true;
  };

  // Reads a template literal's piece from `i` (just past ` or }) to the next
  // ` or ${, and says which it was. `whole`: the piece is the whole literal
  // (it began at the opening backtick and ends at the closing one).
  const readTemplatePiece = (opened) => {
    const start = i;
    let j = start;
    while (j < text.length) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') {
        out.push({ start, end: j, quote: '`', raw: text.slice(start, j), whole: opened });
        i = j + 1;
        return 'end';
      }
      if (c === '$' && text[j + 1] === '{') {
        out.push({ start, end: j, quote: '`', raw: text.slice(start, j), whole: false });
        i = j + 2;
        return 'hole';
      }
      j += 1;
    }
    i = text.length;
    return null;
  };

  const readRegex = () => {
    let j = i + 1;
    let inClass = false;
    while (j < text.length) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '\n') return false;
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) break;
      j += 1;
    }
    if (j >= text.length) return false;
    j += 1;
    while (j < text.length && /[a-z]/i.test(text[j])) j += 1;
    i = j;
    return true;
  };

  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const nl = text.indexOf('\n', i);
      i = nl === -1 ? text.length : nl;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 ? text.length : close + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      if (!readQuoted(c)) return out;
      last = c;
      lastWord = '';
      continue;
    }
    if (c === '`') {
      i += 1;
      const ended = readTemplatePiece(true);
      if (ended === 'hole') holes.push(0);
      else if (!ended) return out;
      last = '`';
      lastWord = '';
      continue;
    }
    if (holes.length && c === '{') {
      holes[holes.length - 1] += 1;
    } else if (holes.length && c === '}') {
      if (holes[holes.length - 1] === 0) {
        holes.pop();
        i += 1;
        const ended = readTemplatePiece(false);
        if (ended === 'hole') holes.push(0);
        else if (!ended) return out;
        last = '`';
        lastWord = '';
        continue;
      }
      holes[holes.length - 1] -= 1;
    }
    if (c === '/' && (REGEX_BEFORE.has(last) || REGEX_KEYWORDS.test(lastWord))) {
      if (readRegex()) {
        last = '/';
        lastWord = '';
        continue;
      }
    }
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (/[\w$]/.test(c)) {
      lastWord = /[\w$]/.test(last) ? lastWord + c : c;
    } else {
      lastWord = '';
    }
    last = c;
    i += 1;
  }
  return out;
}

/** A literal's content as the script sees it; null when it can't be read. */
export function decodeLiteral(raw) {
  const text = String(raw);
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const e = text[i + 1];
    i += 1;
    if (e === undefined) return null;
    if (e === 'n') out += '\n';
    else if (e === 't') out += '\t';
    else if (e === 'r') out += '\r';
    else if (e === 'b') out += '\b';
    else if (e === 'f') out += '\f';
    else if (e === 'v') out += '\v';
    else if (e === '0' && !/[0-9]/.test(text[i + 1] || '')) out += '\0';
    else if (e === 'x') {
      const hex = text.slice(i + 1, i + 3);
      if (!/^[0-9a-f]{2}$/i.test(hex)) return null;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 2;
    } else if (e === 'u') {
      if (text[i + 1] === '{') {
        const close = text.indexOf('}', i + 2);
        const hex = close === -1 ? '' : text.slice(i + 2, close);
        if (!/^[0-9a-f]{1,6}$/i.test(hex) || parseInt(hex, 16) > 0x10ffff) return null;
        out += String.fromCodePoint(parseInt(hex, 16));
        i = close;
      } else {
        const hex = text.slice(i + 1, i + 5);
        if (!/^[0-9a-f]{4}$/i.test(hex)) return null;
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      }
    } else if (e === '\r') {
      if (text[i + 1] === '\n') i += 1; // a line continuation
    } else if (e === '\n' || e === '\u2028' || e === '\u2029') {
      // a line continuation: nothing
    } else if (/[1-9]/.test(e)) {
      return null; // legacy octal: not worth reading
    } else {
      out += e;
    }
  }
  return out;
}

/**
 * `text` written into a literal quoted with `quote`, so that the literal
 * decodes to exactly `text`: backslashes and quotes escaped, line breaks as
 * \n in a quoted string, `${` held back in a template literal, and `</script`
 * broken so the HTML parser doesn't end the script there.
 */
export function escapeForLiteral(text, quote) {
  let out = String(text)
    .replace(/\\/g, '\\\\')
    .replace(/<\/(script)/gi, '<\\/$1')
    .replace(/<!--/g, '<\\!--');
  if (quote === '`') {
    out = out.replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  } else {
    out = out
      .replace(quote === '"' ? /"/g : /'/g, `\\${quote}`)
      .replace(/\r\n|\r|\n/g, '\\n')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }
  return out;
}
