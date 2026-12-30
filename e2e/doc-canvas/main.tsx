// Test-only entry: the doc editor's canvas over a doc that applies its own ops,
// so Playwright can drag a selection across blocks (happy-dom has no editing).
// Every op batch is kept on window.docOps for the spec to read, and every
// "Copy as Markdown" on window.docCopies; a stand-in for the server answers it.
// "Edit with agent" locks the blocks asked about, as DocPane does (agentLocks),
// keeping each request on window.docAsks; window.agentWrite(id, text) stands in
// for the agent's write landing on a block; window.setDocTheme(theme) gives the
// page a theme, as DocPane draws it. ?together: the doc is edited as one open in
// several places, and window.othersEdit(ops, steps) is someone else's edit;
// window.othersHere(people) says who else is there, window.othersLock(ids) which
// blocks their agents have in hand, and window.docCarets keeps where they are
// told this page's caret is.
import React, { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import DocCanvas from '../../src/renderer/cowork/components/doc/DocCanvas';
import { DocThemeContext } from '../../src/renderer/cowork/components/doc/DiagramView';
import { themedProps } from '../../src/renderer/cowork/components/doc/docThemeStyle';
import { applyLocal, settleOps } from '../../src/renderer/cowork/components/doc/docModel';
import { lockBlocks, releaseWritten, setLockedElsewhere, useLockedBlocks } from '../../src/renderer/cowork/components/doc/agentLocks';
import { TogetherContext } from '../../src/renderer/cowork/components/doc/coedit/TogetherContext';
import { createPresence } from '../../src/renderer/cowork/components/doc/coedit/presence';
import { asEdits } from '../../src/renderer/cowork/components/doc/coedit/editorOps';
import { applyOps } from '../../src/renderer/cowork/components/doc/coedit/lateOps';
import { copyRich } from '../../src/renderer/cowork/lib/clipboard';
import '../../src/renderer/lib/i18n';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';
import '../../src/renderer/cowork/components/doc/doc.css';
import '../../src/renderer/cowork/components/doc/docPane.css';

declare global {
  interface Window {
    docOps: unknown[][];
    docCopies: { tab: string; blocks: unknown[]; wrote: boolean }[];
    docAsks: { blockIds: string[]; request: string }[];
    agentWrite: (id: string, text: string) => void;
    setDocTheme: (theme: Record<string, unknown> | null) => void;
    othersEdit: (ops: unknown[], steps: unknown[]) => void;
    othersHere: (people: unknown[]) => void;
    othersLock: (ids: string[]) => void;
    docCarets: unknown[];
  }
}
window.docOps = [];
window.docCopies = [];
window.docAsks = [];
window.docCarets = [];

type Sent = { type: string; text?: string };
/** The server's clipboard route, roughly: each block's text, or its type for one without. Kept once written. */
const copyBlocks = async (tab: string, blocks: Sent[]) => {
  const lines = blocks.map((b) => b.text ?? `[${b.type}]`);
  const wrote = await copyRich({ text: lines.join('\n\n'), html: lines.map((l) => `<p>${l}</p>`).join('') });
  window.docCopies.push({ tab, blocks, wrote });
};
document.body.setAttribute('data-theme', 'light');

const initial = {
  schema: 'cowork.doc/1', id: 'd', title: 'Plan', rev: 1,
  tabs: [{
    id: 't_1', title: 'Plan', blocks: [
      { id: 'b_1', type: 'paragraph', text: 'Alpha beta gamma delta' },
      { id: 'b_2', type: 'heading', level: 2, text: 'Second heading' },
      { id: 'b_3', type: 'bullet', text: 'Item one two three' },
      {
        id: 't_1b', type: 'table',
        columns: [{ id: 'c_1', name: 'Name', kind: 'text' }, { id: 'c_2', name: 'Notes', kind: 'text' }],
        rows: [{ id: 'r_1', cells: { c_1: 'Apples', c_2: 'Fresh' } }],
      },
      { id: 'b_4', type: 'paragraph', text: 'Last paragraph here' },
      { id: 'co', type: 'callout', tone: 'info', title: 'Note 2*3 here', text: 'Callout body text' },
      { id: 'b_5', type: 'numbered', indent: 0, text: 'After callout item' },
      { id: 'td', type: 'task', indent: 0, done: false, text: 'Todo item text' },
      { id: 'cb', type: 'code', language: 'js', code: 'const x = 1;' },
      { id: 'b_6', type: 'paragraph', text: 'Tail paragraph' },
    ],
  }],
};

// ?doc=charts: a chart drawn from a table, and one with its own numbers.
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const charts = {
  ...initial,
  tabs: [{
    id: 't_1', title: 'Plan', blocks: [
      { id: 'b_1', type: 'paragraph', text: 'Sales by month' },
      {
        id: 'tbl', type: 'table',
        columns: [
          { id: 'c_o', name: 'Owner', kind: 'text' }, { id: 'c_m', name: 'Month', kind: 'text' },
          { id: 'c_r', name: 'Revenue', kind: 'number' }, { id: 'c_c', name: 'Cost', kind: 'number' },
        ],
        rows: months.map((m, i) => ({ id: `r_${i}`, cells: { c_o: 'Ann', c_m: m, c_r: String(100 + i * 10), c_c: String(80 + i * 5) } })),
      },
      { id: 'linked', type: 'chart', chart: 'line', title: 'Revenue and cost', unit: '$', source: { table: 'tbl', x: 'Month', y: ['Revenue', 'Cost'] } },
      { id: 'own', type: 'chart', chart: 'bar', title: 'New chart', x: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Value', values: [12, 18, 15, 24] }] },
      { id: 'b_2', type: 'paragraph', text: 'Tail paragraph' },
    ],
  }],
};
// ?doc=diagrams: one that draws, one with a mistake, an ER diagram (its rows
// take the dark flag), and one that tries to fetch from another host.
const diagram = (id: string, code: string) => ({ id, type: 'code', language: 'mermaid', code });
const diagrams = {
  ...initial,
  tabs: [{
    id: 't_1', title: 'Plan', blocks: [
      { id: 'b_1', type: 'paragraph', text: 'How an order moves' },
      diagram('flow', 'flowchart LR\n  A[Start] --> B{Ready?}\n  B -->|Yes| C[Ship it]\n  B -->|No| D[Fix it]\n  D --> B'),
      diagram('bad', 'flowchart LR\n  A[Start --> (('),
      diagram('er', 'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER {\n    int id PK\n    string name\n  }'),
      diagram('init', '%%{init: {"themeCSS": ".node{background-image:url(https://outside.test/css)}", "fontFamily": "x; background:url(https://outside.test/font)", "htmlLabels": true, "flowchart": {"htmlLabels": true}}}%%\nflowchart LR\n  A["<img src=\'https://outside.test/html\'>"] --> B'),
      { id: 'b_2', type: 'paragraph', text: 'Tail paragraph' },
    ],
  }],
};
// ?doc=colors: diagrams with colours of their own. `named` is the first diagram
// drawn on the page: Mermaid knows no diagram types before that.
const pie = 'pie showData\n  "Tea" : 40\n  "Coffee" : 35\n  "Water" : 25';
const withVariables = (variables: string, code: string) => `---\nconfig:\n  themeVariables:\n    ${variables}\n---\n${code}`;
const colors = {
  ...initial,
  tabs: [{
    id: 't_1', title: 'Plan', blocks: [
      diagram('named', 'flowchart LR\n  A[Paid]:::green --> B[Ship]'),
      diagram('pie', pie),
      diagram('pie_own', withVariables('pie1: "#2F6BFF"\n    pie2: "#FF8A3D"\n    pie3: "#20A67A"', pie)),
      diagram('own_class', 'flowchart LR\n  A:::green --> B:::red\n  classDef green fill:#2F6BFF\n  style B fill:#FF8A3D'),
      diagram('address', withVariables('xyChart:\n      backgroundColor: "url(https://outside.test/variable)"', 'xychart-beta\n  x-axis [a]\n  bar [3]')),
      diagram('runaway', withVariables('THEME_COLOR_LIMIT: 1000000', 'gitGraph\n  commit')),
    ],
  }],
};
// ?doc=mindmap: a node of each common shape.
const mindmap = {
  ...initial,
  tabs: [{
    id: 't_1', title: 'Plan', blocks: [
      diagram('mindmap', 'mindmap\n  root((Product launch))\n    [Square]\n    (Rounded)\n    {{Hexagon}}\n    Plain'),
    ],
  }],
};

const docs: Record<string, typeof initial | typeof charts | typeof diagrams | typeof colors | typeof mindmap> = {
  charts, diagrams, colors, mindmap,
};
const query = new URLSearchParams(window.location.search);
const start = docs[query.get('doc') ?? ''] ?? initial;
if (query.get('theme') === 'dark') document.body.setAttribute('data-theme', 'dark');

// What docSession does for the fields, without a server.
type Field = { commit?: () => void; settle?: () => void; moved?: (change: unknown) => void; closing?: (ids: string[]) => void };
const fields = new Set<Field>();
let composing = false;
// The doc as saved: here each edit is, at once.
const saved = { rev: 1, doc: start };
const presence = createPresence({
  doc: () => saved.doc,
  rev: () => saved.rev,
  send: (_type: string, { cursor }: { cursor: unknown }) => { window.docCarets.push(cursor); return true; },
});
const save = (doc: typeof start) => {
  saved.rev += 1;
  saved.doc = doc;
  presence.settled();
};
const shared = !query.has('together') ? null : {
  add: (field: Field) => { fields.add(field); return () => { fields.delete(field); }; },
  composing: () => composing,
  setComposing: (on: boolean) => {
    composing = on;
    if (!on) fields.forEach((f) => f.settle?.());
  },
  together: () => true,
  waiting: () => false,
  presence,
  commit: () => {},
  moved: () => {},
  closing: () => {},
};

function Live() {
  const [doc, setDoc] = useState(start);
  const [theme, setTheme] = useState<Record<string, unknown> | null>(null);
  const locked = useLockedBlocks(initial.id);
  // The newest copy, as useDoc holds it ahead of the render.
  const now = useRef(doc);
  const apply = (asked: unknown[], opts: unknown) => {
    const ops = shared ? asEdits(now.current, asked, opts) : settleOps(now.current, asked, opts);
    if (!ops.length) return Promise.resolve(null);
    window.docOps.push(ops);
    now.current = (shared ? applyOps : applyLocal)(now.current, ops, opts) || now.current;
    setDoc(now.current);
    save(now.current);
    return Promise.resolve(null);
  };
  const askAgent = (ask: { blockIds: string[]; request: string }) => {
    window.docAsks.push(ask);
    lockBlocks(initial.id, ask.blockIds);
  };
  useEffect(() => {
    window.setDocTheme = setTheme;
    window.othersHere = presence.hear;
    window.othersLock = (ids) => {
      fields.forEach((f) => f.commit?.());
      fields.forEach((f) => f.closing?.(ids));
      setLockedElsewhere(initial.id, ids);
    };
    window.othersEdit = (ops, steps) => {
      fields.forEach((f) => f.commit?.());
      const before = now.current;
      now.current = applyOps(before, ops, { tab: 't_1' });
      fields.forEach((f) => f.moved?.({ before, after: now.current, steps: { t_1: steps } }));
      flushSync(() => setDoc(now.current));
      save(now.current);
    };
    window.agentWrite = (id, text) => {
      now.current = applyLocal(now.current, [{ op: 'update', id, set: { text } }], { tab: 't_1' }) || now.current;
      setDoc(now.current);
      releaseWritten(initial.id, { [id]: Date.now() });
    };
  }, []);
  return (
    <div className="doc-root" style={{ height: '100vh', display: 'flex' }}>
      <div className="doc-themed" {...themedProps(theme)}>
        <div className="doc-scroll">
          <TogetherContext.Provider value={shared}>
          <DocThemeContext.Provider value={JSON.stringify(theme)}>
            <DocCanvas doc={doc} tab={doc.tabs[0]} editable apply={apply} onCopyBlocks={copyBlocks} onAskAgent={askAgent}
              locked={locked} />
          </DocThemeContext.Provider>
          </TogetherContext.Provider>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Live />);
