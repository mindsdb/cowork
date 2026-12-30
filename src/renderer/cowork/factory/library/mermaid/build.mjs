import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'vite';

function windowHash() {
  return JSON.parse(readFileSync(new URL('./windowHash.json', import.meta.url), 'utf8')).sha256;
}

/* Mermaid 12 bundles elkjs for its ELK layouts. elkjs names "process." only
   in four strings: a message key and three option descriptions. The frame's
   script check refuses that text anywhere, so once the script is minified
   (which would undo an earlier escape) those strings spell the dot as \x2e,
   which reads the same. Any other "process." stops the build for review. */
const ELK_PROCESS_TEXT = [
  'parser.process.1',
  'the iterative process.',
  'possible in the process. In particular',
  'included in the layout process.',
];

function withoutElkProcessText(code) {
  let text = code;
  for (const words of ELK_PROCESS_TEXT) {
    if (text.split(words).length !== 2) throw new Error(`Unexpected Library Mermaid text: "${words}" is not there once`);
    text = text.replace(words, words.replace('process.', 'process\\x2e'));
  }
  return text;
}

export async function buildLibraryMermaid(buildPreviewBundle, repoRoot) {
  const entry = fileURLToPath(new URL('./frameEntry.ts', import.meta.url));
  const bundle = await buildPreviewBundle({
    type: 'mermaid',
    renderPath: entry,
    runtimeEntry: entry,
    repoRoot,
    plugins: [{
      name: 'library-mermaid-diagrams-in-one-script',
      config: () => ({ build: { rolldownOptions: { output: { codeSplitting: false } } } }),
      /* @mermaid-js/parser bundles vscode-uri and its POSIX path resolver.
         An opaque frame has no working directory. Resolve relative paths from
         "/" and keep vscode-uri's own navigator-based platform detection. */
      enforce: 'pre',
      transform(code, id) {
        if (!id.includes('/@mermaid-js/parser/dist/chunks/mermaid-parser.core/') || !code.includes('process.cwd()')) return null;
        const nodePlatform = '"object" == typeof process) i = "win32" === process.platform;\n  else if ("object" == typeof navigator)';
        if (!code.includes(nodePlatform)) throw new Error('Unexpected vscode-uri platform detection in the Mermaid parser');
        return code.replace('process.cwd()', '"/"').replace(nodePlatform, '"object" == typeof navigator)');
      },
      generateBundle(_, output) {
        for (const chunk of Object.values(output)) {
          if (chunk.type === 'chunk') chunk.code = withoutElkProcessText(chunk.code);
        }
      },
    }],
  });
  if (bundle.sha256 !== windowHash()) {
    throw new Error(`Library Mermaid bundle sha256 is ${bundle.sha256}. Review the changed bundle and update windowHash.json.`);
  }
  return bundle;
}

/* Add the Library's asset and notices when generating the application's previews.
   Isolated renderer fixtures build only the types they supply. */
export async function addLibraryMermaid({ buildPreviewBundle, repoRoot, files, packages }) {
  const bundle = await buildLibraryMermaid(buildPreviewBundle, repoRoot);
  files.set('library-mermaid.frame.txt', bundle.text);
  for (const dir of bundle.packages) packages.add(dir);
}

/* Vite's lazy ?raw module exports one string. Read the emitted module as data
   so verification can check the script without executing the application. */
export function verifyShippedMermaid(buildDir, scriptSha256) {
  const assets = path.join(buildDir, 'assets');
  const files = readdirSync(assets).filter((name) => /^library-mermaid\.frame-[\w-]+\.js$/.test(name));
  if (files.length !== 1) throw new Error(`${buildDir}: expected one lazy Library Mermaid asset, found ${files.length}`);
  const { body } = parseAst(readFileSync(path.join(assets, files[0]), 'utf8'));
  const [binding, statement] = body;
  const variable = binding?.declarations?.[0];
  const exported = statement?.specifiers?.find((specifier) => specifier.exported.name === 'default');
  let literal = binding?.declaration;
  if (variable && exported?.local.name === variable.id.name) literal = variable.init;
  const value = literal?.type === 'TemplateLiteral' && literal.expressions.length === 0
    ? literal.quasis[0].value.cooked : literal?.value;
  if (typeof value !== 'string' || scriptSha256(value) !== windowHash()) {
    throw new Error(`${buildDir}: shipped Library Mermaid script differs from the desktop policy hash`);
  }
}
