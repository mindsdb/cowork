/* The parts Cowork and Factory draw from one component: the view pills and their
   row, the chips, Activity's filters, which are chips on a button, the underline
   tabs, a badge, the text link, the icon toggle, the selection toolbar's buttons,
   and Cowork's gallery column with its category pills. */
import React from 'react';
import { GitPullRequest, Info } from 'lucide-react';
import GalleryColumn from '../../src/renderer/cowork/components/gallery/GalleryColumn';
import { readGalleryManifest } from '../../src/renderer/cowork/components/gallery/galleryManifest';
import { Badge } from '../../src/renderer/cowork/components/ui/Badge';
import Button from '../../src/renderer/cowork/components/ui/Button';
import { Icon } from '../../src/renderer/cowork/components/ui/Icon';
import { Tab, TabList, Tabs } from '../../src/renderer/cowork/components/ui/Tabs';
import '../../src/renderer/cowork/factory/asks/change-card.css';
import { ActivityView } from '../../src/renderer/cowork/factory/inbox/WorkItemActivity';
import '../../src/renderer/cowork/factory/inbox/work-item-page.css';
import { SelectionToolbar } from '../../src/renderer/cowork/factory/library/trayReader';
import { AccessChip, AttentionChip, PillsRow, PropertyChip, UltracodeChip, ViewPill } from '../../src/renderer/cowork/factory/parts';
import rawManifest from '../../src/renderer/visual-fixtures/home-gallery.manifest.json';

/* This server stands in for the console, so no picture loads from outside. */
const manifest = readGalleryManifest(rawManifest, `${location.origin}/gallery-examples/manifest.json`);
const ignore = () => {};
const attach = async () => {};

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
      {/* The change card gives every .btn in it its own height and font. */}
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
        <SelectionToolbar at={{ top: 0, left: 22 }} picking={false} onHighlight={ignore} onNote={ignore} onComment={ignore}
          onTodo={ignore} onAttach={attach} onCancel={ignore} />
      </div>
      <div data-testid="shared-gallery" style={{ display: 'flex', flexDirection: 'column', width: 440, height: 700 }}>
        <GalleryColumn manifest={manifest} onRetry={ignore} onHide={ignore} onStart={ignore} />
      </div>
    </div>
  );
}
