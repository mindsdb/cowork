/*
 * The icon a kind chip draws before a kind's name: one per kind of work
 * (WORK_KINDS) and one per Library group (libraryKinds). Dependency update,
 * Security and Architecture have no icon yet, so their chips show the name
 * alone. glyphs.ts says which icons keep the board's own geometry.
 */
import { ArrowRightLeft, Bug, GitPullRequest, Lightbulb, type LucideIcon } from 'lucide-react';
import type { WorkKind } from '../../../../shared/factory-contract';
import type { LibraryGroup } from '../library/pages';
import {
  BubbleGlyph, ChecklistGlyph, CircleGlyph, FlaskGlyph, GearGlyph, NoteGlyph, PageGlyph, PaperclipGlyph, SparkleGlyph,
  WrenchGlyph,
} from './glyphs';

export const WORK_KIND_ICONS: Readonly<Record<WorkKind, LucideIcon | null>> = {
  feature: SparkleGlyph,
  small_fix: WrenchGlyph,
  debug: Bug,
  pr_review: GitPullRequest,
  refactor: ArrowRightLeft,
  tests: FlaskGlyph,
  docs: PageGlyph,
  dependency_update: null,
  security: null,
  ops: GearGlyph,
  architecture: null,
  general: CircleGlyph,
};

export const LIBRARY_KIND_ICONS: Readonly<Record<LibraryGroup, LucideIcon>> = {
  findings: Lightbulb,
  plans: ChecklistGlyph,
  answers: BubbleGlyph,
  projectNotes: NoteGlyph,
  sources: PaperclipGlyph,
};
