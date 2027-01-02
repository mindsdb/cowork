import { describe, expect, it } from 'vitest';

import { MAX_SHELL_DEPTH, parseShellScript, type ShellCommand, ShellTooDeep } from './shell-script';

/* Each command's words, as text, with its assignments ahead of them. */
function commands(source: string): string[][] {
  return parseShellScript(source).commands.map((command) => [...command.assignments, ...command.words].map((word) => word.text));
}

describe('the commands a shell command runs', () => {
  it('splits on every separator and newline', () => {
    expect(commands('a 1; b 2 && c || d | e & f |& g\nh ;; i')).toEqual([['a', '1'], ['b', '2'], ['c'], ['d'], ['e'], ['f'], ['g'], ['h'], ['i']]);
  });

  it('removes quotes and applies escapes', () => {
    expect(commands(`git push 'a b' "c \\"d\\" \\$e" f\\ g $'\\x70ush\\n' $"h" i"j"'k'`)).toEqual([
      ['git', 'push', 'a b', 'c "d" $e', 'f g', 'push\n', 'h', 'ijk'],
    ]);
  });

  it('joins a line continuation inside and between words', () => {
    expect(commands('git \\\n pu\\\nsh origin')).toEqual([['git', 'push', 'origin']]);
  });

  it('reads the commands inside every kind of substitution, nested', () => {
    expect(commands('echo $(git push) `gh pr merge 1` ${x:-$(a)} $((1 + $(b))) <(c) >(d) "$(e "$(f)")" ${ g; } ${| h; } $[1 + `i`]')).toEqual([
      ['git', 'push'], ['gh', 'pr', 'merge', '1'], ['a'], ['b'], ['1', '+', '$(b)'], ['c'], ['d'], ['f'], ['e', '$(f)'], ['g'], ['h'], ['i'],
      ['echo', '$(git push)', '`gh pr merge 1`', '${x:-$(a)}', '$((1 + $(b)))', '<(c)', '>(d)', '$(e "$(f)")', '${ g; }', '${| h; }', '$[1 + `i`]'],
    ]);
  });

  it('keeps assignments apart from the command, quoted values included', () => {
    const [inner, command] = parseShellScript('A="x y" B=$(c) GH_REPO=o/r gh pr merge 1').commands;
    expect(inner.words.map((word) => word.text)).toEqual(['c']);
    expect(command.assignments.map((word) => word.text)).toEqual(['A=x y', 'B=$(c)', 'GH_REPO=o/r']);
    expect(command.words.map((word) => word.text)).toEqual(['gh', 'pr', 'merge', '1']);
  });

  it('drops keywords and a function’s name, and reads groups and subshells', () => {
    expect(commands('if a; then b; elif c; else d; fi; while e; do f; done; { g; }; (h); ! i; function n { j; }; m() { k; }; case x in y) l;; esac'))
      .toEqual([['a'], ['b'], ['c'], ['d'], ['e'], ['f'], ['g'], ['h'], ['i'], ['j'], ['m'], ['k'], ['x', 'in', 'y'], ['l']]);
  });

  it('reads zsh’s repeat, always and a command after [[ ]], and bash’s named coproc', () => {
    expect(commands('repeat 3 a 1; { b; } always { c; }; if [[ -n x ]] d; while [[ x < y ]] e; [[ -n x ]] && f; coproc N { g; }; coproc h'))
      .toEqual([['a', '1'], ['b'], ['c'], ['[[', '-n', 'x', ']]'], ['d'], ['[[', 'x', ']]'], ['e'], ['[[', '-n', 'x', ']]'], ['f'], ['g'], ['h']]);
  });

  it('keeps zsh’s reading apart where a lone } ends a command for zsh and is a word for bash', () => {
    const script = parseShellScript('{ git status } always { git push }; repeat $N { gh pr merge 1 }');
    const texts = (reading: readonly ShellCommand[] | null) => reading?.map((command) => command.words.map((word) => word.text));
    expect(texts(script.commands)).toEqual([['git', 'status', '}', 'always', '{', 'git', 'push', '}'], ['gh', 'pr', 'merge', '1', '}']]);
    expect(texts(script.zsh)).toEqual([['git', 'status'], ['git', 'push'], ['gh', 'pr', 'merge', '1']]);
    expect(parseShellScript('{ git status; } && echo "}" \\}').zsh).toBeNull();
  });

  it('records the subshells each command runs in, and none for a group or ${ }', () => {
    const scopes = parseShellScript('a; (b; (c); $(d) `e`); { f; }; ${ g; }; <(h); i | j & k').commands
      .map((command) => [command.words[0].text, command.scope]);
    expect(scopes).toEqual([
      ['a', []], ['b', [0]], ['c', [0, 1]], ['d', [0, 2]], ['e', [0, 3]], ['$(d)', [0]], ['f', []], ['g', []], ['${ g; }', []], ['h', [4]], ['<(h)', []],
      ['i', [5]], ['j', [6]], ['k', []],
    ]);
  });

  it('skips redirection targets and comments, and keeps a here-document or here-string as input', () => {
    const script = parseShellScript("a 2>&1 >out <in &>all {fd}>x # b c\ncat <<'EOF' >x\ngit push\nEOF\nd <<<'gh pr merge 1'\ne <<-X\n\t$(f)\n\tX\ng");
    expect(script.commands.map((command) => command.words.map((word) => word.text))).toEqual([['a'], ['cat'], ['d'], ['e'], ['f'], ['g']]);
    expect(script.commands.map((command) => command.input)).toEqual([null, 'git push\n', 'gh pr merge 1', '$(f)\n', null, null]);
  });

  it('reads a here-document inside a substitution as data', () => {
    expect(commands(`gh pr create --body "$(cat <<'EOF'\nthen git push\nEOF\n)" && b`)).toEqual([
      ['cat'], ['gh', 'pr', 'create', '--body', "$(cat <<'EOF'\nthen git push\nEOF\n)"], ['b'],
    ]);
  });

  it('marks the commands it reads inside another command’s word, and no other', () => {
    const script = parseShellScript('a `b` "$(c)" <(d) ${ e; } ${x:-$(f)}; (g); { h; }; i <<X\n$(j)\nX\nk');
    expect(script.commands.map((command) => [command.words[0].text, command.nested])).toEqual([
      ['b', true], ['c', true], ['d', true], ['e', true], ['f', true], ['a', false], ['g', false], ['h', false], ['i', false], ['j', true], ['k', false],
    ]);
  });

  it('marks words whose value only the shell knows', () => {
    const words = parseShellScript('a $x "$y" ~/z f* \'$q\' "r" s').commands[0].words;
    expect(words.map((word) => word.expands)).toEqual([false, true, true, true, true, false, false, false]);
  });

  it('marks words the shell may split: an expansion outside double quotes', () => {
    const words = parseShellScript('a $x a$x ${x} $(b) a`c` $((1)) "$y" "a$(d)" \'$q\' $\'e f\' $"g $h" ~/z f* {i,j} <(k)').commands.at(-1)!.words;
    expect(words.map((word) => [word.text, word.splits])).toEqual([
      ['a', false], ['$x', true], ['a$x', true], ['${x}', true], ['$(b)', true], ['a`c`', true], ['$((1))', true], ['$y', false],
      ['a$(d)', false], ['$q', false], ['e f', false], ['g $h', false], ['~/z', false], ['f*', false], ['{i,j}', false], ['<(k)', false],
    ]);
  });

  it('marks words the shell may split in double quotes too: an expansion that makes a word for each element', () => {
    const words = parseShellScript('a "$@" "a${b[@]}" "${(f)c}" "${=d}" "a$=e" $=f "$*" "${#g}" "${h}"').commands.at(-1)!.words;
    expect(words.map((word) => [word.text, word.splits])).toEqual([
      ['a', false], ['$@', true], ['a${b[@]}', true], ['${(f)c}', true], ['${=d}', true], ['a$=e', true], ['$=f', true], ['$*', false],
      ['${#g}', false], ['${h}', false],
    ]);
  });

  it('marks words with an unquoted glob or brace, which may make several words', () => {
    const words = parseShellScript('a f* a?b [x] {i,j} "*" \'?\' \\[ ~/z $x').commands.at(-1)!.words;
    expect(words.map((word) => [word.text, word.globs])).toEqual([
      ['a', false], ['f*', true], ['a?b', true], ['[x]', true], ['{i,j}', true], ['*', false], ['?', false], ['[', false], ['~/z', false],
      ['$x', false],
    ]);
  });

  it('reads no command in a quoted here-document, an escaped backquote or single quotes', () => {
    expect(commands("cat <<'EOF'\n`a` $(b)\nEOF\ncat <<\"X\"\n`c`\nX\ncat <<-'Y'\n\t$(d)\n\tY\necho \"\\`e\\`\" '`f`' \\`g\\`\ncat <<Z\n\\`h\\` \\$(i)\nZ"))
      .toEqual([['cat'], ['cat'], ['cat'], ['echo', '`e`', '`f`', '`g`'], ['cat']]);
  });

  it('reads an unclosed quote or bracket to the end', () => {
    expect(commands("git push 'origin")).toEqual([['git', 'push', 'origin']]);
    expect(commands('echo $(git push')).toEqual([['git', 'push'], ['echo', '$(git push']]);
    expect(commands('echo "${x:-$(git push)')).toEqual([['git', 'push'], ['echo', '${x:-$(git push)']]);
  });

  it('stops past the deepest nesting it reads', () => {
    const nested = (depth: number) => `${'$('.repeat(depth)}git push${')'.repeat(depth)}`;
    expect(commands(nested(MAX_SHELL_DEPTH))[0]).toEqual(['git', 'push']);
    expect(() => parseShellScript(nested(MAX_SHELL_DEPTH + 1))).toThrow(ShellTooDeep);
    expect(() => parseShellScript('a', MAX_SHELL_DEPTH + 1)).toThrow(ShellTooDeep);
  });
});

/* Codex 0.175.0 under approval_policy = "never", with a prompt rule for
   `git push` and `gh pr merge`, refused each of these, so it split them and
   checked each part against its rules. */
const CODEX_SPLITS = [
  'git push origin HEAD && true', 'true && git push origin HEAD', 'git push origin HEAD; true', 'true | git push', 'cd . && git push',
  'git status\ngit push', 'git push origin "HEAD"', "git push origin 'HEAD'", 'git push --force-with-lease=main:abc origin',
  'git push -o ci.skip origin', 'gh pr merge 12 --body "it\'s done"', 'gh pr merge 12 && echo ok', 'echo a | gh pr merge 1',
  'git push origin HEAD || true', '  git push', 'git push;', 'gh pr merge 12 --body="x y"', "gh pr merge 12 --body='x'",
  'git push origin a"b"', 'git push origin HEAD:main', 'git push origin +main', 'git push origin @', 'git push origin %x',
  'gh pr merge 1 --body ,', 'git push origin a,b', 'git push origin ""', "git push origin ''", "git push origin 'a b' && echo 'c d'",
  'cd /tmp && git push', 'git push\n', '\ngit push', 'git push ;  true', 'git push\torigin', "git push origin 'it''s'",
  "git push 'origin' HEAD -- x", 'git push origin a=b', 'git push origin -- -x', 'echo then && git push', 'gh pr merge 1 | cat',
  "gh pr merge 1 --body 'line1\nline2'", 'gh pr merge 1 --body "line1\nline2"', 'gh pr merge 1 --body-file /tmp/body.md',
  "gh pr merge 1 --body 'it'\"'\"'s'", "git push origin 'a$b'", 'git push origin "a#b"', "git push origin 'a\\b'", 'git push origin "a\'b"',
  "git push origin 'é ü'", 'git push origin "\t"', 'gh pr merge 1 --body \'"quoted"\'', 'git push origin "a!b"',
];
/* Forms Codex also split, which the check reads as unsplit, to stay on the
   side that never lets a write past. */
const CODEX_SPLITS_CHECK_DOESNT = ['git push origin !x', 'git push origin héad', 'git push origin\\\nHEAD'];
/* Codex ran each of these with no ask: it checked each as one command. */
const CODEX_DOESNT_SPLIT = [
  'git push 2>&1', 'git push > out.txt', 'FOO=1 git push', '(git push)', 'git push origin $(echo HEAD)',
  'git push origin $BRANCH', 'git push origin "$BRANCH"', 'git push origin ~/x', 'git push origin feat*', 'git push origin HEAD\\:main',
  "git push origin $'HEAD'", 'git push origin {a,b}', 'git status && git push 2>/dev/null', 'git push origin HEAD &', 'git push # comment',
  '{ git push; }', 'if true; then git push; fi', 'export A=1; git push', 'git\\ push', 'git push origin "$(git branch --show-current)"',
  'git push origin main^', 'git push origin main~1', 'git push origin [x]', 'git push origin "a\\"b"', 'local x; git push', 'then git push',
  "'git' push", '"gh" pr merge 1', 'gh pr merge 1 --body "$(cat <<\'EOF\'\nhello\nEOF\n)"', 'git push origin a#b',
];

describe('whether Codex splits a command', () => {
  it.each(CODEX_SPLITS)('reads %j as split', (source) => {
    expect(parseShellScript(source).plain).toBe(true);
  });

  it.each([...CODEX_SPLITS_CHECK_DOESNT, ...CODEX_DOESNT_SPLIT])('reads %j as one command', (source) => {
    expect(parseShellScript(source).plain).toBe(false);
  });
});
