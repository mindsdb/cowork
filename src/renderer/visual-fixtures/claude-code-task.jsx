import './claude-code-task-bridge';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import CodingTerminal from '../cowork/components/CodingTerminal';
import { ConfirmModal } from '../cowork/components/ConfirmModal';
import { DeleteTaskWork } from '../cowork/components/DeleteTaskWork';

/* A saved Claude Code task's view and its delete prompt. In the app they need
   a task an older build saved and the desktop bridge, which
   claude-code-task-bridge.js stands in for. Open with `npm run dev:renderer`
   at /claude-code-task-fixture.html; ?case=delete shows the delete prompt,
   and ?theme=dark the dark pass. */

const params = new URLSearchParams(window.location.search);
document.body.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

const WORK = {
  ok: true,
  work: {
    worktree: '/Users/someone/repo/.claude-mindshub/tasks/task-1',
    branch: 'claude/task-1',
    uncommitted: ['src/billing/invoice.ts', 'notes/plan.md'],
    /* More than the prompt lists, so it shows the first ten and counts the rest. */
    ignored: ['.env', 'node_modules/', ...Array.from({ length: 11 }, (_, i) => `packages/p${i + 1}/dist/`)],
    unheldCommits: [{ sha: '3f2a9c1', subject: 'Draft the invoice export' }],
    unheldCommitCount: 1,
    unheldShas: ['3f2a9c1d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a39'],
    head: '3f2a9c1d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a39',
    branchTip: '3f2a9c1d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a39',
  },
};

const page = params.get('case') === 'delete' ? (
  <ConfirmModal
    open
    title="Delete this task?"
    message="The conversation history and any per-task scratchpad cells will be removed. This can't be undone."
    note={<DeleteTaskWork check={WORK} />}
    confirmLabel="Delete"
    cancelLabel="Keep"
    destructive
    onClose={() => {}}
    onConfirm={() => {}}
  />
) : (
  <main style={{ padding: 32, maxWidth: 820 }}>
    <section data-shot="task-view" style={{ height: 320, display: 'flex', border: '1px solid var(--line)', borderRadius: 10, overflow: 'hidden' }}>
      <CodingTerminal taskId="task-1" projectPath="/Users/someone/repo" projectId="project-1" />
    </section>
  </main>
);

createRoot(document.getElementById('root')).render(<StrictMode>{page}</StrictMode>);
