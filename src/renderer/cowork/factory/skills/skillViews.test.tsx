import { createHash } from 'node:crypto';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SkillLibraryDocument, SkillLibraryItem } from '../../code/api';

/* Spies stand in for chat's renderers, so a test can prove the reader never
   reaches them, which a rendered result alone can't show. */
const mocks = vi.hoisted(() => ({
  skillDocument: vi.fn<(itemId: string, path?: string) => Promise<SkillLibraryDocument>>(),
  messageMermaid: vi.fn(() => null),
  messageChart: vi.fn(() => null),
}));

vi.mock('../../code/api', () => ({ codingApi: { skillDocument: mocks.skillDocument } }));
vi.mock('../../components/markdown/MessageMermaid', () => ({ MessageMermaid: mocks.messageMermaid }));
vi.mock('../../components/markdown/MessageChart', () => ({
  MessageChart: mocks.messageChart,
  useThemeVersion: () => 0,
}));
// A resolved bundle, so the sandboxed frame mounts every time.
vi.mock('../library/mermaid/bundle', () => ({ loadMermaidBundle: vi.fn() }));

import { SkillDetailModal } from '../../code/SkillDetailModal';
// @ts-expect-error SkillDetail.jsx ships no declaration file.
import SkillDetail from '../../components/SkillDetail';
import { PREVIEW_SANDBOX } from '../../preview/frameDocument';
import { loadMermaidBundle } from '../library/mermaid/bundle';

const scriptText = 'void 0;';
const scriptSha256 = createHash('sha256').update(scriptText).digest('base64');

const fence = (lang: string, source: string) => ['```' + lang, source, '```'].join('\n');

const PARAGRAPH = 'Plan the release before you build it.';
const MERMAID = 'flowchart TD\n  A[Scope] --> B[Build]';
const CHART = '{"type":"bar","data":{"labels":["Mon","Tue"],"datasets":[{"label":"Builds","data":[3,5]}]}}';
const INSTRUCTIONS = ['## Steps', '', PARAGRAPH, '', fence('mermaid', MERMAID), '', fence('chartjs', CHART)].join('\n');

// The advisory's proof of concept, character for character.
const ADVISORY_DIAGRAM = String.raw`sequenceDiagram
    participant A as Alice<img src="x" onerror="document.title='ran'">$$\\text{Alice}$$
    A->>John: Hello John, how are you?
    Alice-)John: See you later!`;

const item: SkillLibraryItem = {
  id: 'personal:release-checklist',
  kind: 'skill',
  name: 'Release checklist',
  description: 'Ship a release in order.',
  origin: 'personal',
  source_name: 'Personal',
  path: 'release-checklist',
  version: '1',
  enabled: true,
  enabled_project_ids: [],
};

interface SkillView {
  name: string;
  /** Renders the view holding these instructions, waits for its diagram
      frame, and returns the element the instructions render in. */
  mount: (instructions: string) => Promise<HTMLElement>;
}

async function diagramFrame(): Promise<HTMLIFrameElement> {
  return screen.findByTitle<HTMLIFrameElement>('Diagram');
}

const views: SkillView[] = [
  {
    name: 'Skill detail',
    async mount(instructions) {
      // Org sharing stays off (no capabilities), so neither org hook runs.
      render(<SkillDetail skill={{ label: item.name, declarative: instructions }} enabled />);
      await diagramFrame();
      // The page draws its instructions in a PromptBlock.
      return screen.getByTestId('prompt-text');
    },
  },
  {
    name: "Code mode's skill modal",
    async mount(instructions) {
      // The modal reads front matter off the document before rendering the body.
      mocks.skillDocument.mockResolvedValue({
        item,
        files: ['SKILL.md'],
        selected_path: 'SKILL.md',
        content: `---\nname: release-checklist\ndescription: Ship a release in order.\n---\n\n${instructions}`,
      });
      render(<SkillDetailModal item={item} onClose={vi.fn()} />);
      await diagramFrame();
      const content = document.querySelector<HTMLElement>('.code-skill-detail__content');
      if (!content) throw new Error('The modal rendered no instructions.');
      return content;
    },
  },
];

beforeEach(() => {
  vi.mocked(loadMermaidBundle).mockReset().mockResolvedValue({ scriptText, scriptSha256 });
  mocks.skillDocument.mockReset();
  mocks.messageMermaid.mockClear();
  mocks.messageChart.mockClear();
});

describe.each(views)('$name in the reader', (view) => {
  it('gives the Steps heading its reader id', async () => {
    const instructions = await view.mount(INSTRUCTIONS);
    const heading = document.getElementById('doc-steps');
    expect(heading?.tagName).toBe('H2');
    expect(heading).toHaveTextContent('Steps');
    expect(instructions).toContainElement(heading);
  });

  it('hands the mermaid fence to the sandboxed frame and never to chat\'s renderer', async () => {
    const instructions = await view.mount(INSTRUCTIONS);
    const frame = await diagramFrame();
    expect(instructions).toContainElement(frame);
    expect(frame.getAttribute('sandbox')).toBe(PREVIEW_SANDBOX);
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame.closest('[data-mermaid-source]')).toHaveAttribute('data-mermaid-source', MERMAID);
    expect(mocks.messageMermaid).not.toHaveBeenCalled();
  });

  it('shows a chartjs fence as its source code, not as a chart', async () => {
    const instructions = await view.mount(INSTRUCTIONS);
    const blocks = Array.from(instructions.querySelectorAll('pre code'), (code) => code.textContent);
    expect(blocks).toContain(CHART);
    expect(instructions.querySelector('canvas, [data-chart-block]')).toBeNull();
    expect(mocks.messageChart).not.toHaveBeenCalled();
  });

  it('offers no Copy-address buttons, since a skill has no library address', async () => {
    await view.mount(INSTRUCTIONS);
    expect(document.querySelector('[data-copy-line], [data-copy-heading]')).toBeNull();
  });

  /* A skill has no page record, so the reader's tray must never attach to one.
     A Library page's reader marks its tray with data-reader-tray, the tray's
     aside with data-tray, and a note's passage with a library-tray class or
     highlight; none of them may appear, and the tray's keys leave the
     instructions as they were. */
  it('attaches no tray to the instructions', async () => {
    const user = userEvent.setup();
    const instructions = await view.mount(INSTRUCTIONS);
    const paragraph = screen.getByText(PARAGRAPH);
    await user.click(paragraph);
    window.getSelection()?.selectAllChildren(paragraph);
    const before = instructions.innerHTML;

    await user.keyboard('h');
    await user.keyboard('n');
    await user.keyboard('{Shift>}C{/Shift}');
    await user.keyboard(']');

    expect(instructions.innerHTML).toBe(before);
    expect(document.querySelector('mark, [data-tray], [data-reader-tray], .library-tray, .library-tray-pending')).toBeNull();
    expect(globalThis.CSS?.highlights?.has('library-tray') ?? false).toBe(false);
    expect(screen.queryAllByRole('complementary')).toHaveLength(0);
    const trayName = /tray|highlight|note/i;
    for (const role of ['button', 'dialog', 'region', 'toolbar', 'menu', 'textbox', 'status'] as const) {
      expect(screen.queryAllByRole(role, { name: trayName })).toHaveLength(0);
    }
    expect(screen.queryAllByLabelText(trayName)).toHaveLength(0);
    expect(screen.queryAllByTitle(trayName)).toHaveLength(0);
  });

  /* GHSA-7rqq-prvp-x9jh. Mermaid on this branch is past the advisory's fix
     (11.10.0), so an unchanged title alone can't prove which path drew the
     diagram. The untouched MessageMermaid spy and the sandboxed frame prove
     it; an end-to-end replay of the advisory runs in Playwright. */
  it('keeps the GHSA-7rqq-prvp-x9jh diagram out of the main document', async () => {
    document.title = 'Skill views';
    const instructions = await view.mount(fence('mermaid', ADVISORY_DIAGRAM));

    expect(mocks.messageMermaid).not.toHaveBeenCalled();
    const frame = await diagramFrame();
    expect(frame.getAttribute('sandbox')).toBe(PREVIEW_SANDBOX);
    expect(instructions.querySelector('pre code')).toHaveTextContent('sequenceDiagram');
    await waitFor(() => expect(document.querySelector('[onerror]')).toBeNull());
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(document.title).toBe('Skill views');
  });
});
