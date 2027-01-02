/* The parts Cowork and Factory draw from one component: the view pills and their
   row, the chips, Activity's filters, which are chips on a button, the underline
   tabs, a badge, the text link, the icon toggle, the selection toolbar's buttons,
   a composer's picks in the coordinator's row and in an engine agent's composer,
   a bordered harness pick, and Cowork's gallery column with its category pills. */
import React from 'react';
import { GitPullRequest, Info } from 'lucide-react';
import type { CodingSession } from '../../src/renderer/cowork/code/api';
import { CodeComposer } from '../../src/renderer/cowork/code/CodeComposer';
import '../../src/renderer/cowork/code/code.css';
import { ComposerFrame } from '../../src/renderer/cowork/components/chat/ComposerFrame';
import GalleryColumn from '../../src/renderer/cowork/components/gallery/GalleryColumn';
import { readGalleryManifest } from '../../src/renderer/cowork/components/gallery/galleryManifest';
import { Badge } from '../../src/renderer/cowork/components/ui/Badge';
import Button from '../../src/renderer/cowork/components/ui/Button';
import { Icon } from '../../src/renderer/cowork/components/ui/Icon';
import { Tab, TabList, Tabs } from '../../src/renderer/cowork/components/ui/Tabs';
import '../../src/renderer/cowork/factory/asks/change-card.css';
import { ActivityView } from '../../src/renderer/cowork/factory/inbox/WorkItemActivity';
import '../../src/renderer/cowork/factory/coordinator/coordinator-panel.css';
import { HarnessMenu } from '../../src/renderer/cowork/factory/harness/HarnessMenu';
import '../../src/renderer/cowork/factory/inbox/work-item-page.css';
import { SelectionToolbar } from '../../src/renderer/cowork/factory/library/SelectionToolbar';
import { AccessChip, AttentionChip, PillsRow, PropertyChip, UltracodeChip, ViewPill } from '../../src/renderer/cowork/factory/parts';
import { StartPicks } from '../../src/renderer/cowork/factory/start/StartPicks';
import rawManifest from '../../src/renderer/visual-fixtures/home-gallery.manifest.json';

/* This server stands in for the console, so no picture loads from outside. */
const manifest = readGalleryManifest(rawManifest, `${location.origin}/gallery-examples/manifest.json`);
const ignore = () => {};
const attach = async () => {};

const ENGINE_SESSION: CodingSession = {
  schema_version: 1, id: 'e0000000-0000-4000-8000-000000000001', title: 'Trace the failure', engine_id: 'codex', engine_adapter_version: '1',
  model: 'gpt-sol-6-1', reasoning_effort: 'xhigh', permission_mode: 'read_only', task_mode: 'build', status: 'completed',
  source_path: '/work/repo', workspace_path: '/work/repo', workspace_kind: 'git_worktree', source_dirty: false,
  event_count: 2, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:01:00Z', factory_owned: true,
};
const ENGINE_PICKS = <StartPicks inComposer fixedHarness supported={false} engineSupported flexibleUltracode={false} disabled={false}
  pick={{ harness: 'codex_engine', model: 'gpt-sol-6-1', effort: 'xhigh', ultracode: false }} onChange={ignore}
  models={[{ id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }]}
  modelMeta={{ modelProviders: { 'gpt-sol-6-1': 'openai' }, modelEfforts: { 'gpt-sol-6-1': { efforts: ['low', 'medium', 'high', 'xhigh'] } } }} />;

export function SharedParts() {
  return (
    <div style={{ width: 900 }}>
      <div data-testid="shared-pills">
        <Tabs defaultValue="open">
          <PillsRow label="Views">
            <ViewPill value="open" count={8}>Open</ViewPill>
            <ViewPill value="done" count={14}>Done</ViewPill>
            <ViewPill value="all">All</ViewPill>
            <ViewPill value="closed" disabled>Closed</ViewPill>
          </PillsRow>
        </Tabs>
      </div>
      <div data-testid="shared-chips" style={{ display: 'flex', gap: 6, padding: 22 }}>
        <PropertyChip icon={GitPullRequest}>PR #812</PropertyChip>
        <AttentionChip count={1} />
        <UltracodeChip harness="claude_code" on />
        <AccessChip harness="codex_engine" mode="full_access" />
      </div>
      <div data-testid="shared-filters" style={{ padding: 22 }}>
        <ActivityView entries={[]} filter="all" onFilter={ignore} models={undefined} onOpenFinding={ignore} userInitials="" />
      </div>
      <div data-testid="shared-tabs" style={{ padding: 22 }}>
        <Tabs defaultValue="overview">
          <TabList aria-label="Sections">
            <Tab value="overview">Overview</Tab>
            <Tab value="activity">Activity</Tab>
          </TabList>
        </Tabs>
      </div>
      <div data-testid="shared-badge" style={{ padding: 22 }}><Badge>Beta</Badge></div>
      <p data-testid="shared-links" style={{ margin: 0, padding: 22, color: 'var(--ink-3)', font: '600 14px/1.5 var(--font-sans)' }}>
        The page did not load. <Button variant="link">Retry</Button> or <Button variant="link" disabled>Undo</Button>
      </p>
      {/* The change card's buttons, beside a link in its text. */}
      <div data-testid="shared-card-link" style={{ padding: 22 }}>
        <section className="factory-change-card">
          <p style={{ margin: 0 }}>Made Urgent · <Button variant="link">Undo</Button></p>
          <Button size="sm">Dismiss</Button>
        </section>
      </div>
      <div data-testid="shared-toggles" style={{ display: 'flex', gap: 6, padding: 22 }}>
        <Button icon variant="subtle" size="sm" toggle aria-pressed="false" aria-label="Off"><Icon of={Info} size={16} /></Button>
        <Button icon variant="subtle" size="sm" toggle aria-pressed="true" aria-label="Pressed"><Icon of={Info} size={16} /></Button>
        <Button icon variant="subtle" size="sm" toggle aria-expanded="true" aria-label="Open"><Icon of={Info} size={16} /></Button>
        <Button icon variant="subtle" size="sm" toggle data-active="" aria-label="Filtered"><Icon of={Info} size={16} /></Button>
      </div>
      <div data-testid="shared-toolbar" style={{ position: 'relative', height: 50 }}>
        <SelectionToolbar at={{ top: 0, bottom: 0, left: 22 }} container={null} picking={false} onLeave={ignore} onHighlight={ignore} onNote={ignore} onComment={ignore}
          onTodo={ignore} onAttach={attach} onCancel={ignore} />
      </div>
      {/* The coordinator's row (CoordinatorPanel.tsx): its picks in Cowork's composer toolbar. */}
      <div data-testid="shared-coordinator-picks" style={{ padding: 22 }}>
        <ComposerFrame>
          <div className="composer-toolbar">
            <span className="factory-coordinator-picks">
              <StartPicks inComposer agent="the coordinator" supported engineSupported flexibleUltracode={false} disabled={false}
                pick={{ harness: 'claude_code', launch_mode: 'own_login', model: null, effort: 'high', ultracode: false }} onChange={ignore} />
            </span>
          </div>
        </ComposerFrame>
      </div>
      <div data-testid="shared-engine-composer" style={{ padding: 22 }}>
        <CodeComposer session={ENGINE_SESSION} busy={false} onSend={attach} onStop={attach} commands={[]} onClientCommand={ignore} picks={ENGINE_PICKS} />
      </div>
      {/* Outside a composer's toolbar, as in the Start box, the harness pick has a border. */}
      <div data-testid="shared-harness" style={{ padding: 22 }}>
        <ComposerFrame style={{ padding: 10 }}>
          <HarnessMenu agent="Build" availability={{ paths: ['claudeOwn', 'anton'], terminalTabs: true }} value="claudeOwn" onChange={ignore} />
        </ComposerFrame>
      </div>
      <div data-testid="shared-gallery" style={{ display: 'flex', flexDirection: 'column', width: 440, height: 700 }}>
        <GalleryColumn manifest={manifest} onRetry={ignore} onHide={ignore} onStart={ignore} />
      </div>
    </div>
  );
}
