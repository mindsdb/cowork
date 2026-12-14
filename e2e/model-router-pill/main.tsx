// Test-only entry: the artifact viewer's quick-edit bar with the real model
// picker on Model Router, so Playwright can measure the pill (happy-dom has no
// layout). ?state=fallback names a model that can't run; ?theme picks the theme.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { QuickEditBar } from '../../src/renderer/cowork/components/artifact/quickEdit/QuickEditBar.jsx';
import { ModelEffortPicker } from '../../src/renderer/cowork/components/ModelEffortPicker.jsx';
import { MODEL_ROUTER } from '../../src/renderer/cowork/lib/modelCatalog';
import '../../src/renderer/lib/i18n';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';
import '../../src/renderer/cowork/components/artifact/artifactWorkspace.css';

const params = new URLSearchParams(location.search);
document.body.setAttribute('data-theme', params.get('theme') || 'dark');

const astra = { id: 'gpt-6-astra', name: 'GPT-6 Astra' };
const air = { id: 'mindshub_air', name: 'MindsHub Air' };
const modelMeta = {
  planningModel: astra.id,
  planningProvider: 'minds-cloud',
  planningReasoningEffort: 'medium',
  modelEnabled: { [air.id]: true, [astra.id]: params.get('state') !== 'fallback' },
  modelDisabledReasons: params.get('state') === 'fallback' ? { [astra.id]: 'wallet_empty' } : {},
  modelEfforts: { [astra.id]: { efforts: ['low', 'medium', 'high'], default: 'medium' } },
};

const controller = { messages: [], running: false, direct: true, send: async () => {}, askAgent: async () => {}, queue: [] };
const picker = (
  <ModelEffortPicker models={[air, astra]} modelMeta={modelMeta} model={MODEL_ROUTER} onModelChange={() => {}} onEffortChange={() => {}} />
);

createRoot(document.getElementById('root')!).render(
  <div className="artifact-quick-edit-host"><QuickEditBar controller={controller} picker={picker} /></div>,
);
