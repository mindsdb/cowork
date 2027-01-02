/* Test-only entry: the three views that show a skill's instructions in the
   Library's reader, with their reads answered here, so Playwright can replay
   GHSA-7rqq-prvp-x9jh in a real browser under the desktop window's strict
   policy. `?view=detail` is Cowork's skill detail, `?view=modal` is Code
   mode's skill modal and `?view=factory` is Factory's read-only skill view.
   Each shows a skill whose instructions hold the advisory's diagram;
   `&diagram=plain` swaps in a plain sequence diagram, the control that shows
   the frame draws in this fixture. */
import React from 'react';
import { createRoot } from 'react-dom/client';
// @ts-expect-error SkillDetail.jsx ships no declaration file.
import SkillDetail from '../../src/renderer/cowork/components/SkillDetail';
import { SkillDetailModal } from '../../src/renderer/cowork/code/SkillDetailModal';
import type { SkillLibraryItem } from '../../src/renderer/cowork/code/api';
import { FactorySkillDialog } from '../../src/renderer/cowork/factory/skills/FactorySkillView';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';

const ADVISORY_DIAGRAM = String.raw`sequenceDiagram
    participant A as Alice<img src="x" onerror="document.title='ran'">$$\\text{Alice}$$
    A->>John: Hello John, how are you?
    Alice-)John: See you later!`;
const PLAIN_DIAGRAM = 'sequenceDiagram\n    Alice->>John: Hello John, how are you?';
const params = new URLSearchParams(location.search);
const diagram = params.get('diagram') === 'plain' ? PLAIN_DIAGRAM : ADVISORY_DIAGRAM;
const INSTRUCTIONS = ['## Steps', '', 'Draw the handoff before you start.', '', '```mermaid', diagram, '```'].join('\n');

const skill = { label: 'release-checklist', description: 'Ship a release in order.', declarative: INSTRUCTIONS, enabled: true };
const item: SkillLibraryItem = {
  id: 'personal:release-checklist', kind: 'skill', name: 'release-checklist', description: skill.description,
  origin: 'personal', source_name: 'Personal', path: 'release-checklist', version: '1', enabled: true, enabled_project_ids: [],
};

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (url.pathname === '/api/v1/skills/') return Response.json({ skills: [skill], canShare: false });
  if (url.pathname === '/api/v1/coding/skills/library/content') {
    return Response.json({
      item, files: ['SKILL.md'], selected_path: 'SKILL.md',
      content: `---\nname: ${skill.label}\ndescription: ${skill.description}\n---\n\n${INSTRUCTIONS}`,
    });
  }
  return realFetch(input, init);
};

document.title = 'Skill reader';
const view = params.get('view');
const noop = () => {};

function Fixture() {
  if (view === 'modal') return <SkillDetailModal item={item} onClose={noop} />;
  if (view === 'factory') {
    return <FactorySkillDialog open label={skill.label} onClose={noop} onBack={noop} onEditInSkillsLibrary={noop} />;
  }
  return <SkillDetail skill={skill} />;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture /></React.StrictMode>);
