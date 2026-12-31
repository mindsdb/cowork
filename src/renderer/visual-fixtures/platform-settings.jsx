import { useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import SettingsView from '../cowork/views/settings/SettingsView';
import Composer from '../cowork/components/Composer';
import ChatView from '../cowork/views/ChatView';
import HomeView from '../cowork/views/HomeView';
import { Modal, ModalHeader, ModalBody } from '../cowork/components/ui/Modal';
import { ToastProvider } from '../cowork/components/ui/Toast';
import { FactoryProjectSettingsProvider } from '../cowork/factory/projectSettings/FactoryProjectSettings';
import { LanguageHeaderSelect } from '../cowork/views/settings/LanguageSection';
import { AUTH, BILLING, skillLayerRoute } from './skill-layers-scenario';
import { KIND_SCENES, KindSaveRefused, kindStagesScenario } from './kind-stages-scenario';

/* Render the real components against synthetic data, using the build's platform
   flag. With BUILD_TARGET=web, use Vite's /@fs/ URL for this checkout's
   src/renderer/platform-settings-fixture.html to bypass the app's login route.
   Query views: settings (default), composer, card&code=provider_auth, and home.
   Settings takes ?records, which opens Factory › Records on the desktop
   bridge the HTML entry sets (see the entry for its pending cases), and
   ?health=match|gap|integer, which opens Factory › Health on that bridge, and
   ?kinds, which opens Factory › Kinds of work with For: auth on the same
   bridge: the projects auth and billing, the R12-Kinds board's picks, and
   each kind's skill with its layer in the ENG-5314 boards' scenario
   (skill-layers-scenario.ts), in App's Settings dialog (its height and the
   Language pick in its header). The stages and their steps are
   kind-stages-scenario.ts's, whose other scenes ?kinds=<scene> shows, such as
   ?kinds=layers or ?kinds=managed, and a save changes them here.
   ?records&standards opens Factory › Standards and learning on ?records'
   bridge, with coding standards of the user's own and no other standard.
   Composer accepts catalog=empty and readonly=true. The HTML entry stubs all
   fetch calls before modules load, and ?kinds and &standards answer their
   Factory reads here before them. Saves stay in this page's React state.
   This entry is not an input of either production build. */

const params = new URLSearchParams(window.location.search);
const noop = () => {};
const kinds = params.has('kinds');
const kindStages = kindStagesScenario(KIND_SCENES.find(scene => scene === params.get('kinds')));
const standards = params.has('standards');
const model = { id: 'configured-model', name: 'Configured model' };
const modelMeta = {
  modelEfforts: { [model.id]: { efforts: ['low', 'medium', 'high'], default: 'medium' } },
};

/* ?kinds: the Start picks' models, and each kind's row as R12-Kinds draws it,
   but for General: Kinds of work offers only the Start paths, so a row on
   Anton reads "Skipped on this build", and General runs on Claude Code here. */
const KIND_MODELS = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' }, { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' },
];
const KIND_MODEL_META = { modelEfforts: {
  'claude-opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  'claude-sonnet-5-5': { efforts: ['low', 'medium', 'high'] },
  'gpt-6.1-sol': { efforts: ['low', 'medium', 'high', 'xhigh'] },
} };
const KIND_ROWS = [
  ['feature', 'claude_code', 'claude-opus-5-5', 'high', 'manual'],
  ['small_fix', 'claude_code', 'claude-sonnet-5-5', 'medium', 'manual'],
  ['debug', 'claude_code', 'claude-opus-5-5', 'xhigh', 'manual'],
  ['pr_review', 'codex_tab', 'gpt-6.1-sol', 'high', 'manual'],
  ['pr_fix', 'claude_code', 'claude-opus-5-5', 'high', 'manual'],
  ['refactor', 'claude_code', 'claude-opus-5-5', 'high', 'manual'],
  ['tests', 'codex_tab', 'gpt-6.1-sol', 'medium', 'auto'],
  ['docs', 'claude_code', 'claude-sonnet-5-5', 'low', 'auto'],
  ['dependency_update', 'codex_tab', 'gpt-6.1-sol', 'low', 'auto'],
  ['security', 'claude_code', 'claude-opus-5-5', 'max', 'manual'],
  ['ops', 'claude_code', 'claude-sonnet-5-5', 'medium', 'manual'],
  ['architecture', 'claude_code', 'claude-opus-5-5', 'xhigh', 'manual'],
  ['general', 'claude_code', 'claude-sonnet-5-5', 'medium', 'manual'],
].map(([kind, harness, rowModel, effort, mode]) => ({
  id: `kind-${kind}`, owner_user_id: 'fixture-user', project_id: null, work_kind: kind, harness,
  launch_mode: harness === 'claude_code' ? 'own_login' : null, model: rowModel, effort,
  ultracode: kind === 'architecture', mode,
}));
/* The routes this module answers itself, before the scenario's. */
const FACTORY_ROUTES = {
  '/factory/kind-of-work': KIND_ROWS,
  /* The user's own skills, which a stage's Change menu lists. */
  '/skills/': { skills: ['team-review-checklist', 'release-notes'].map(label => ({ label, name: label, description: '', declarative: '', enabled: true, projects: [] })) },
  '/factory/memory-folder': { default: null, project: null, effective: null },
};
/* The kind-stages routes: a read, one stage's save, and a kind's reset. */
function kindStagesRoute(url, init) {
  const [, rest] = url.pathname.split('/factory/kind-stages');
  if (rest === undefined) return undefined;
  const projectId = url.searchParams.get('project_id');
  const [kind, stage] = rest.split('/').filter(Boolean);
  if (!kind) return Response.json(kindStages.read(projectId));
  if (stage === 'reset') return Response.json(kindStages.reset(projectId, kind));
  try {
    return Response.json(kindStages.save(projectId, kind, stage, JSON.parse(init.body)));
  } catch (error) {
    if (!(error instanceof KindSaveRefused)) throw error;
    return Response.json({ detail: error.message }, { status: 409 });
  }
}
if (kinds || standards) {
  const stub = window.fetch;
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
    const route = Object.keys(FACTORY_ROUTES).find((path) => url.pathname.endsWith(path));
    const stages = route ? undefined : kindStagesRoute(url, init);
    if (stages) return stages;
    const body = route ? FACTORY_ROUTES[route] : skillLayerRoute(url);
    return body === undefined ? stub(input, init) : Response.json(body);
  };
}
const initialSettings = {
  providers: [{ type: 'openai-compatible', apiKey: '***', baseUrl: 'https://provider.example.test/v1', name: 'Configured provider' }],
  openaiBaseUrl: 'https://provider.example.test/v1',
  planningProvider: 'openai-compatible', codingProvider: 'openai-compatible', routerProvider: 'openai-compatible',
  planningModel: model.id, codingModel: model.id, routerModel: model.id,
  modelMode: 'default', configReady: true,
  recommendedModels: { 'openai-compatible': [model.id] },
  memoryMode: 'off', episodicMemory: false, proactiveDashboards: false, actFirst: true, inlineVisuals: true, proactiveMode: true,
  maxToolRounds: '50', maxContinuations: '5', maxTurnTokens: '1250000',
};

function SettingsFixture() {
  const [settings, setSettings] = useState(initialSettings);
  const [section, setSection] = useState(standards ? 'factoryStandards' : params.has('records') ? 'factoryRecords' : params.has('health') ? 'factoryHealth' : kinds ? 'factoryKinds' : 'agent');
  /* ?kinds: App's Settings dialog (App.jsx's Settings Modal and ModalHeader). */
  const shell = kinds ? { height: 'min(820px, 88vh)' } : { height: 792, maxHeight: 792 };
  return <Modal open onClose={noop} size="lg" {...shell} labelledBy="fixture-settings-title">
    <ModalHeader id="fixture-settings-title" title="Settings" onClose={noop} right={kinds ? <LanguageHeaderSelect /> : undefined} />
    <ModalBody padding="0" style={{ overflowY: 'hidden', display: 'flex', flexDirection: 'column' }}>
      {/* Kinds of work opens a skill through the provider App mounts at its root. */}
      <FactoryProjectSettingsProvider connections={[]} defaultEngineId="claude_code" defaultModel={model.id} models={[]} modelMeta={modelMeta}
        skillScopeKey="fixture" onOpenConnectors={noop} onOpenSkills={noop}>
      <SettingsView
        settings={settings}
        setSetting={(key, value) => setSettings((current) => ({ ...current, [key]: value }))}
        onSave={async (patch) => { setSettings((current) => ({ ...current, ...patch })); return {}; }}
        theme="dark" skin="normal" customTheme={{}}
        onThemeChange={noop} onSkinChange={noop} onCustomThemeChange={noop}
        agentLabel="Anton" serverOnline section={section} onSectionChange={setSection} factoryAccountKey="fixture"
        {...(kinds && { factoryProjects: [AUTH, BILLING], factoryKindsEntry: { projectId: AUTH.id }, factoryModels: KIND_MODELS, factoryModelMeta: KIND_MODEL_META })}
      />
      </FactoryProjectSettingsProvider>
    </ModalBody>
  </Modal>;
}

function ComposerFixture() {
  const [selected, setSelected] = useState(model);
  const [effort, setEffort] = useState('high');
  return <div id="composer-fixture" style={{ width: 780, margin: 40 }}>
    <Composer
      onSend={noop} projects={[]} project={{ name: 'general' }}
      model={selected} onModelChange={setSelected} modelMeta={modelMeta}
      models={params.get('catalog') === 'empty' ? [] : [model]}
      modelReadOnly={params.get('readonly') === 'true'}
      effort={effort} onEffortChange={setEffort} onOpenSettings={noop}
      prefill={{ text: 'Summarize the week', bump: 1 }}
    />
  </div>;
}

function CardFixture() {
  const code = params.get('code') || 'provider_auth';
  const message = code === 'provider_required'
    ? { role: 'provider_required' }
    : { role: 'error', code, content: 'Synthetic provider refusal', failedModel: model.id, reconnectable: false };
  return <div style={{ width: 1000, height: 680, margin: 32 }}>
    <ChatView
      task={{ id: 'fixture-task', title: 'Example task', status: 'idle', messages: [message] }}
      onSend={noop} onOpenSettings={noop} model={model} models={[model]} modelMeta={modelMeta}
    />
  </div>;
}

document.body.dataset.theme = 'dark';
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

const view = params.get('view');
/* The "+ New project" dialog, which the composer opens, needs a toast provider,
   as the app's own root gives it. */
createRoot(document.getElementById('root')).render(
  <ToastProvider>
    {view === 'composer' ? <ComposerFixture />
      : view === 'card' ? <CardFixture />
        : view === 'home' ? <div style={{ width: 1000, height: 600, margin: 32 }}>
          <HomeView greeting="Good morning" activeTasks={[]} skipIntro serverOnline configReady={false} onOpenSettings={noop} />
        </div>
          : <SettingsFixture />}
  </ToastProvider>,
);
