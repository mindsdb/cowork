import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useTranslation } from '../../lib/i18n';
import Ico from '../components/Icons';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import type { EngineCommand, SkillLibraryItem } from './api';
import { skillSupersedesHint } from './presentation';
import { useSkillLibrary } from './useSkillLibrary';


export type CodePaletteItem =
  | {
      id: string;
      kind: 'skill';
      section: 'skills';
      invocation: string;
      label: string;
      description: string;
      scope: string;
      skill: SkillLibraryItem;
    }
  | {
      id: string;
      kind: 'command';
      section: 'commands';
      invocation: string;
      label: string;
      description: string;
      argumentHint: string;
      command: EngineCommand;
    };

function skillInvocation(skill: SkillLibraryItem): string {
  const path = skill.path.replace(/\/SKILL\.md$/i, '');
  return `$${path.split('/').filter(Boolean).pop() || skill.name}`;
}

export function useCodePaletteItems({
  commands,
  query,
  projectId,
}: {
  commands: EngineCommand[];
  query: string | null;
  projectId?: string | null;
}): CodePaletteItem[] {
  const { t } = useTranslation('code');
  const skills = useSkillLibrary(projectId).page.items;

  return useMemo(() => {
    if (query == null) return [];
    const normalized = query.trim().toLowerCase();
    const matches = (...values: Array<string | undefined>) => !normalized || values.some((value) => value?.toLowerCase().includes(normalized));

    const skillItems: CodePaletteItem[] = skills
      .filter((skill) => {
        if (skill.kind !== 'skill' || !skill.name || !skill.enabled) return false;
        return matches(skill.name, skill.description, skill.source_name);
      })
      .map((skill) => ({
        id: `mindshub-skill:${skill.id}`,
        kind: 'skill' as const,
        section: 'skills' as const,
        invocation: skillInvocation(skill),
        label: skill.name,
        description: skill.description || t('commandPalette.skillFallback'),
        scope: [skill.source_name, skillSupersedesHint(skill)].filter(Boolean).join(' · '),
        skill,
      }));
    const seenInvocations = new Set<string>();
    const uniqueSkillItems = skillItems.filter((item) => {
      const invocation = item.invocation.toLowerCase();
      if (seenInvocations.has(invocation)) return false;
      seenInvocations.add(invocation);
      return true;
    });

    const commandItems: CodePaletteItem[] = commands
      .filter((command) => matches(command.name, command.label, command.description, command.argument_hint || undefined))
      .map((command) => ({
        id: `agent-command:${command.name}`,
        kind: 'command' as const,
        section: 'commands' as const,
        invocation: `/${command.name}`,
        label: command.label,
        description: command.description,
        argumentHint: command.argument_hint || '',
        command,
      }));

    return [...uniqueSkillItems, ...commandItems];
  }, [commands, query, skills, t]);
}

export function CodeCommandPalette({
  items,
  query,
  selectedIndex,
  agentLabel,
  onQueryChange,
  onSelectedIndexChange,
  onChoose,
  onViewSkill,
  onDismiss,
}: {
  items: CodePaletteItem[];
  query: string;
  selectedIndex: number;
  agentLabel: string;
  onQueryChange: (query: string) => void;
  onSelectedIndexChange: (index: number) => void;
  onChoose: (item: CodePaletteItem) => void;
  onViewSkill: (skill: SkillLibraryItem) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation('code');
  const paletteRef = useRef<HTMLDivElement>(null);
  const [availableHeight, setAvailableHeight] = useState<number>();
  const skills = items.filter((item) => item.section === 'skills');
  const commands = items.filter((item) => item.section === 'commands');
  const selected = Math.min(selectedIndex, Math.max(0, items.length - 1));

  useLayoutEffect(() => {
    const palette = paletteRef.current;
    if (!palette?.parentElement?.classList.contains('code-start-composer')) {
      setAvailableHeight(undefined);
      return undefined;
    }

    const fitToViewport = () => {
      const remainingHeight = window.innerHeight - palette.getBoundingClientRect().top - 12;
      setAvailableHeight(Math.max(150, Math.min(430, remainingHeight)));
    };
    fitToViewport();
    window.addEventListener('resize', fitToViewport);
    return () => window.removeEventListener('resize', fitToViewport);
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onDismiss();
      return;
    }
    if (!items.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      onSelectedIndexChange((selected + 1) % items.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      onSelectedIndexChange((selected - 1 + items.length) % items.length);
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      onChoose(items[selected]);
    }
  };

  const renderItem = (item: CodePaletteItem) => {
    const index = items.indexOf(item);
    return (
      <div
        key={item.id}
        className={`code-command-palette__item${index === selected ? ' is-selected' : ''}`}
        onMouseEnter={() => onSelectedIndexChange(index)}
        onMouseDown={(event) => event.preventDefault()}
      >
        <button
          type="button"
          role="option"
          aria-selected={index === selected}
          className="code-command-palette__choose"
          onClick={() => onChoose(item)}
        >
          <code>{item.invocation}</code>
          <span>
            <strong>{item.label}</strong>
            <small>{item.description}</small>
          </span>
          <em>{item.kind === 'skill' ? item.scope : item.argumentHint}</em>
        </button>
        {item.kind === 'skill' && (
          <Button
            size="xxs"
            variant="subtle"
            className="code-command-palette__view"
            aria-label={t('skills.view.viewItem', { name: item.label })}
            onClick={() => onViewSkill(item.skill)}
          >
            {t('commandPalette.view')}
          </Button>
        )}
      </div>
    );
  };

  return (
    <div
      ref={paletteRef}
      className="code-command-palette"
      role="listbox" /* ds-ignore: composer autocomplete; the textarea keeps focus and drives the keys */
      aria-label={t('commandPalette.ariaLabel')}
      style={availableHeight ? { maxHeight: availableHeight } : undefined}
      onKeyDown={handleKeyDown}
    >
      <div className="code-command-palette__search">
        <Input
          value={query}
          onChange={onQueryChange}
          size="sm"
          leading={Ico.search(14)}
          placeholder={t('commandPalette.search')}
          aria-label={t('commandPalette.search')}
        />
      </div>
      <div className="code-command-palette__list">
        {skills.length > 0 && (
          <section aria-label={t('commandPalette.skillsSection')}>
            <div className="code-command-palette__section section-label">
              <span>{t('commandPalette.skillsSection')}</span>
            </div>
            {skills.map(renderItem)}
          </section>
        )}
        {commands.length > 0 && (
          <section aria-label={t('commandPalette.commandsSection', { agent: agentLabel })}>
            <div className="code-command-palette__section section-label">
              <span>{t('commandPalette.commandsSection', { agent: agentLabel })}</span>
            </div>
            {commands.map(renderItem)}
          </section>
        )}
        {!items.length && (
          <div className="code-command-palette__empty">{t('commandPalette.empty')}</div>
        )}
      </div>
    </div>
  );
}
