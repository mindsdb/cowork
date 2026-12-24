/* Every shared part, laid out as the PARTS boards draw them, so Playwright can
   measure each one and a screenshot can sit beside its board. */
import React from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Bot, GitPullRequest, Terminal } from 'lucide-react';
import { WORK_KINDS } from '../../src/shared/factory-contract';
import {
  AccessChip, AttentionChip, DenseRow, EffortChip, GroupBar, LibraryKindChip, PartTime, PillsRow, PropertyChip,
  StateDot, UltracodeChip, useGroupFolds, ViewPill, WorkKindChip, type DotState, type PartTimeKind,
} from '../../src/renderer/cowork/factory/parts';

const LIBRARY_GROUPS = ['findings', 'plans', 'answers', 'projectNotes', 'sources', 'images'] as const;
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const STATES: readonly [DotState, string][] = [
  ['needs_you', 'Needs you'], ['working', 'Working'], ['idle', 'Idle'], ['done', 'Done'], ['stopped', 'Stopped'], ['failed', 'Failed'],
];
const TIMES: readonly [PartTimeKind, string][] = [
  ['waiting', '34 min'], ['running', '49 min'], ['idle', '3 h'], ['stopped', 'Mon'], ['due', 'Fri'], ['dueToday', 'Today'], ['done', '9:52 AM'],
  ['failed', '8:14 AM'],
];

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section data-testid={id} aria-label={title} style={{ marginBottom: 28 }}>
      <h2 style={{ margin: '0 0 10px 22px', color: 'var(--ink-3)', fontSize: 12, fontWeight: 500 }}>{title}</h2>
      {children}
    </section>
  );
}

const wrap: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, padding: '0 22px' };

function List() {
  const folds = useGroupFolds<'needs_you' | 'working'>();
  return (
    <div data-testid="list" style={{ border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden', margin: '0 22px' }}>
      <GroupBar state="needs_you" name="Needs you" shown={2} total={2} folded={folds.isFolded('needs_you')}
        onToggle={() => folds.toggle('needs_you')} controls="rows-needs-you" />
      <div id="rows-needs-you" hidden={folds.isFolded('needs_you')}>
        <DenseRow state="needs_you" name="Fix the flaky login test" context="Review · Fix plan"
          chips={[<WorkKindChip key="k" kind="small_fix" />, <PropertyChip key="a" icon={Bot}>3 agents</PropertyChip>,
            <AttentionChip key="q" count={1} />, <PropertyChip key="p" icon={GitPullRequest}>PR #812</PropertyChip>]}
          time={<PartTime kind="waiting" value="34 min" />} />
        <DenseRow state="needs_you" name="Build" context="Add retry to the sync job"
          chips={[<PropertyChip key="h" icon={Terminal}>Claude · your sign-in · Opus 5.5</PropertyChip>,
            <EffortChip key="e" harness="claude_code" level="xhigh" />, <UltracodeChip key="u" harness="claude_code" on />,
            <AttentionChip key="q" count={1} />]}
          time={<PartTime kind="waiting" value="2 min" />} />
        <DenseRow state="idle" name="Ask about retry limits" context="Add retry to the sync job"
          chips={[<PropertyChip key="h" icon={Terminal}>Anton · Sonnet 5.5</PropertyChip>,
            <EffortChip key="e" harness="anton" level="high" />, <AccessChip key="m" harness="anton" mode="full_access" />]}
          time={<PartTime kind="idle" value="3 h" />} />
      </div>
      <GroupBar state="working" name="Working" shown={1} total={3} folded={folds.isFolded('working')}
        onToggle={() => folds.toggle('working')} controls="rows-working" />
      <div id="rows-working" hidden={folds.isFolded('working')}>
        <DenseRow state="working" name="Review" context="Speed up the test suite"
          chips={[<PropertyChip key="h" icon={Terminal}>Codex · MindsHub · GPT-6.1 Sol</PropertyChip>,
            <EffortChip key="e" harness="codex_engine" level="high" />, <AccessChip key="m" harness="codex_engine" mode="full_access" />]}
          time={<PartTime kind="running" value="49 min" />} />
      </div>
    </div>
  );
}

export function Gallery() {
  return (
    <div style={{ width: 1180, padding: '24px 0' }}>
      <Section id="pills" title="View pills">
        <BaseTabs.Root defaultValue="open">
          <PillsRow label="Inbox views">
            <ViewPill value="open" count={8}>Open</ViewPill>
            <ViewPill value="done" count={14}>Done</ViewPill>
            <ViewPill value="all" count={25}>All</ViewPill>
          </PillsRow>
        </BaseTabs.Root>
        <BaseTabs.Root defaultValue="terminal">
          <PillsRow label="Agent views">
            <ViewPill value="chat">Chat</ViewPill>
            <ViewPill value="terminal">Terminal</ViewPill>
            <ViewPill value="messages">Messages</ViewPill>
          </PillsRow>
        </BaseTabs.Root>
      </Section>
      <Section id="kinds" title="Kinds of work and Library kinds">
        <div style={wrap}>{WORK_KINDS.map(kind => <WorkKindChip key={kind} kind={kind} />)}</div>
        <div style={{ ...wrap, marginTop: 8 }}>{LIBRARY_GROUPS.map(group => <LibraryKindChip key={group} group={group} />)}</div>
      </Section>
      <Section id="chips" title="Property, tinted and access chips">
        <div style={wrap}>
          <PropertyChip icon={Terminal}>Claude · your sign-in · Opus 5.5</PropertyChip>
          <PropertyChip icon={GitPullRequest}>PR #812</PropertyChip>
          <PropertyChip icon={Bot}>3 agents</PropertyChip>
          <AttentionChip count={1} />
          <UltracodeChip harness="claude_code" on />
          <AccessChip harness="codex_engine" mode="full_access" />
        </div>
      </Section>
      <Section id="effort" title="Effort">
        <div style={wrap}>
          {LEVELS.map(level => <EffortChip key={level} harness="claude_code" level={level} />)}
          <EffortChip harness="codex_engine" level="ultra" />
        </div>
      </Section>
      <Section id="dots" title="State dots">
        <div style={{ ...wrap, gap: 18 }}>
          {STATES.map(([state, name]) => (
            <span key={state} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--ink)', fontSize: 13 }}>
              <StateDot state={state} />{name}
            </span>
          ))}
        </div>
      </Section>
      <Section id="times" title="Times">
        <div style={{ ...wrap, gap: 18 }}>{TIMES.map(([kind, value]) => <PartTime key={kind} kind={kind} value={value} />)}</div>
      </Section>
      <Section id="rows" title="Group bars and dense rows">
        <List />
      </Section>
      {/* The first row in the right pane of a split at 1440 by 900: 590px
          inside the box's border. */}
      <Section id="narrow" title="A row in a 590px pane">
        <div style={{ width: 592, border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden', margin: '0 22px' }}>
          <DenseRow state="needs_you" name="Fix the flaky login test" context="Review · Fix plan"
            chips={[<WorkKindChip key="k" kind="small_fix" />, <PropertyChip key="a" icon={Bot}>3 agents</PropertyChip>,
              <AttentionChip key="q" count={1} />, <PropertyChip key="p" icon={GitPullRequest}>PR #812</PropertyChip>]}
            time={<PartTime kind="waiting" value="34 min" />} />
        </div>
      </Section>
      {/* As wide as card 7's row on PARTS-Linear-v4, so the two pair. */}
      <Section id="failed" title="A failed agent's time">
        <div style={{ width: 514, border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden', margin: '0 22px' }}>
          <DenseRow state="failed" name="Tests" context="Speed up the test suite"
            chips={[<PropertyChip key="h" icon={Terminal}>Claude · your sign-in · Opus 5.5</PropertyChip>]}
            time={<PartTime kind="failed" value="8:14 AM" />} />
        </div>
      </Section>
    </div>
  );
}
