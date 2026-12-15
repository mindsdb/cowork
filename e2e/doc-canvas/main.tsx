// Test-only entry: the doc editor's canvas over a doc that applies its own ops,
// so Playwright can drag a selection across blocks (happy-dom has no editing).
// Every op batch is kept on window.docOps for the spec to read, and every
// "Copy as Markdown" on window.docCopies; a stand-in for the server answers it.
// "Edit with agent" locks the blocks asked about, as DocPane does (agentLocks),
// keeping each request on window.docAsks; window.agentWrite(id, text) stands in
// for the agent's write landing on a block.
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import DocCanvas from '../../src/renderer/cowork/components/doc/DocCanvas';
import { applyLocal } from '../../src/renderer/cowork/components/doc/docModel';
import { lockBlocks, releaseWritten, useLockedBlocks } from '../../src/renderer/cowork/components/doc/agentLocks';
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
  }
}
window.docOps = [];
window.docCopies = [];
window.docAsks = [];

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

function Live() {
  const [doc, setDoc] = useState(initial);
  const locked = useLockedBlocks(initial.id);
  const apply = (ops: unknown[], opts: unknown) => {
    window.docOps.push(ops);
    setDoc((d) => applyLocal(d, ops, opts) || d);
    return Promise.resolve(null);
  };
  const askAgent = (ask: { blockIds: string[]; request: string }) => {
    window.docAsks.push(ask);
    lockBlocks(initial.id, ask.blockIds);
  };
  useEffect(() => {
    window.agentWrite = (id, text) => {
      setDoc((d) => applyLocal(d, [{ op: 'update', id, set: { text } }], { tab: 't_1' }) || d);
      releaseWritten(initial.id, { [id]: Date.now() });
    };
  }, []);
  return (
    <div className="doc-root" style={{ height: '100vh', display: 'flex' }}>
      <div className="doc-scroll">
        <DocCanvas doc={doc} tab={doc.tabs[0]} editable apply={apply} onCopyBlocks={copyBlocks} onAskAgent={askAgent}
          locked={locked} />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Live />);
