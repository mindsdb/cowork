/* The parts Cowork and Factory draw from one component: the view pills and their
   row, the chips, Activity's filters, which are chips on a button, the underline
   tabs, a badge, and Cowork's gallery column with its category pills. */
import React from 'react';
import { GitPullRequest } from 'lucide-react';
import GalleryColumn from '../../src/renderer/cowork/components/gallery/GalleryColumn';
import { readGalleryManifest } from '../../src/renderer/cowork/components/gallery/galleryManifest';
import { Badge } from '../../src/renderer/cowork/components/ui/Badge';
import { Tab, TabList, Tabs } from '../../src/renderer/cowork/components/ui/Tabs';
import { ActivityView } from '../../src/renderer/cowork/factory/inbox/WorkItemActivity';
import '../../src/renderer/cowork/factory/inbox/work-item-page.css';
import { AccessChip, AttentionChip, PillsRow, PropertyChip, UltracodeChip, ViewPill } from '../../src/renderer/cowork/factory/parts';
import rawManifest from '../../src/renderer/visual-fixtures/home-gallery.manifest.json';

/* This server stands in for the console, so no picture loads from outside. */
const manifest = readGalleryManifest(rawManifest, `${location.origin}/gallery-examples/manifest.json`);
const ignore = () => {};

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
      <div data-testid="shared-gallery" style={{ display: 'flex', flexDirection: 'column', width: 440, height: 700 }}>
        <GalleryColumn manifest={manifest} onRetry={ignore} onHide={ignore} onStart={ignore} />
      </div>
    </div>
  );
}
