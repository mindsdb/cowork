/*
 * The parts' glyphs that the boards draw from an older Lucide's geometry.
 * Cowork's lucide-react (1.31) redrew each of these, so its icon differs
 * from the board's by more than half a unit: a new sparkle, wrench handle,
 * flask, page and note corner, gear, checklist line spacing, speech bubble
 * tail, paperclip, moon, calendar, book and sliders, layers whose lower two
 * end in rounded corners 0.65 units higher, a 10-unit circle where the
 * board's General circle is 8, and no square at the board's stop size. Each
 * glyph here keeps the board's exact paths (PARTS-Linear-v4's gen.py), so a
 * chip matches the board. Icon draws them like any Lucide glyph. Where
 * Lucide's icon draws the board's shape, a part imports it instead: bug,
 * git-pull-request, arrow-right-left, lightbulb, chevrons-up, lock,
 * hourglass, loader-circle, check, circle-x, shield and chevron-down. The
 * work item page's glyph, which no Lucide icon draws, keeps the board's paths
 * here too.
 */
import { createLucideIcon } from 'lucide-react';

/* Feature: the four-point sparkle with one small cross. */
export const SparkleGlyph = createLucideIcon('factory-sparkle', [
  ['path', {
    d: 'M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.14-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.14a.5.5 0 0 1 .96 0l1.58 6.14a2 2 0 0 0 1.44 1.44l6.14 1.58a.5.5 0 0 1 0 .96l-6.14 1.58a2 2 0 0 0-1.44 1.44l-1.58 6.14a.5.5 0 0 1-.96 0z',
    key: 'star',
  }],
  ['path', { d: 'M20 3v4M22 5h-4', key: 'cross' }],
]);

/* Small fix: the wrench with the shorter handle. */
export const WrenchGlyph = createLucideIcon('factory-wrench', [
  ['path', {
    d: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z',
    key: 'wrench',
  }],
]);

/* Tests: the conical flask with its liquid line at y 16. */
export const FlaskGlyph = createLucideIcon('factory-flask', [
  ['path', {
    d: 'M10 2v7.53a2 2 0 0 1-.21.9L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.07-10.13a2 2 0 0 1-.21-.9V2',
    key: 'flask',
  }],
  ['path', { d: 'M8.5 2h7M7 16h10', key: 'lines' }],
]);

/* Docs: a page with a folded corner and three lines. */
export const PageGlyph = createLucideIcon('factory-page', [
  ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z', key: 'sheet' }],
  ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4', key: 'fold' }],
  ['path', { d: 'M16 13H8M16 17H8M10 9H8', key: 'lines' }],
]);

/* Ops: the side bar's Settings gear. */
export const GearGlyph = createLucideIcon('factory-gear', [
  ['circle', { cx: '12', cy: '12', r: '3', key: 'hub' }],
  ['path', {
    d: 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
    key: 'teeth',
  }],
]);

/* General: a plain circle of radius 8. */
export const CircleGlyph = createLucideIcon('factory-circle', [
  ['circle', { cx: '12', cy: '12', r: '8', key: 'circle' }],
]);

/* Architecture: three stacked layers, the lower two open with pointed ends. */
export const LayersGlyph = createLucideIcon('factory-layers', [
  ['path', {
    d: 'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z',
    key: 'top',
  }],
  ['path', { d: 'm22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65', key: 'bottom' }],
  ['path', { d: 'm22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65', key: 'middle' }],
]);

/* Plan: two checks beside three lines at y 6, 12 and 18. */
export const ChecklistGlyph = createLucideIcon('factory-checklist', [
  ['path', { d: 'm3 17 2 2 4-4', key: 'check-low' }],
  ['path', { d: 'm3 7 2 2 4-4', key: 'check-high' }],
  ['path', { d: 'M13 6h8', key: 'line-1' }],
  ['path', { d: 'M13 12h8', key: 'line-2' }],
  ['path', { d: 'M13 18h8', key: 'line-3' }],
]);

/* Answer: a round speech bubble with a pointed tail. */
export const BubbleGlyph = createLucideIcon('factory-bubble', [
  ['path', { d: 'M7.9 20A9 9 0 1 0 4 16.1L2 22Z', key: 'bubble' }],
]);

/* Project notes: a note with a square folded corner. */
export const NoteGlyph = createLucideIcon('factory-note', [
  ['path', { d: 'M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z', key: 'sheet' }],
  ['path', { d: 'M15 3v6h6', key: 'fold' }],
]);

/* Source: the paperclip. */
export const PaperclipGlyph = createLucideIcon('factory-paperclip', [
  ['path', {
    d: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48',
    key: 'clip',
  }],
]);

/* Idle's time: the crescent moon with pointed tips. */
export const MoonGlyph = createLucideIcon('factory-moon', [
  ['path', { d: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z', key: 'moon' }],
]);

/* Stopped's time: a 14-unit stop square, smaller than Lucide's 18-unit square. */
export const StopGlyph = createLucideIcon('factory-stop', [
  ['rect', { x: '5', y: '5', width: '14', height: '14', rx: '2', key: 'square' }],
]);

/* Paused's time: two bars as tall as the stop square. */
export const PauseGlyph = createLucideIcon('factory-pause', [
  ['rect', { x: '5', y: '5', width: '4', height: '14', rx: '1', key: 'left' }],
  ['rect', { x: '15', y: '5', width: '4', height: '14', rx: '1', key: 'right' }],
]);

/* A due date's time: the calendar whose page runs from y 4 to 22. */
export const CalendarGlyph = createLucideIcon('factory-calendar', [
  ['rect', { x: '3', y: '4', width: '18', height: '18', rx: '2', key: 'page' }],
  ['path', { d: 'M16 2v4M8 2v4M3 10h18', key: 'rings' }],
]);

/* The Library: a closed book with its spine curved at the bottom left, as
   every Library row draws it. The side bar's Library row draws lucide's Book. */
export const BookGlyph = createLucideIcon('factory-book', [
  ['path', { d: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20', key: 'spine' }],
  ['path', { d: 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z', key: 'cover' }],
]);

/* A work item's page: a rounded square with two lines of text, which the
   breadcrumb draws before a work item's title. */
export const WorkItemGlyph = createLucideIcon('factory-work-item', [
  ['rect', { x: '4', y: '4', width: '16', height: '16', rx: '3', key: 'sheet' }],
  ['path', { d: 'M8 10h8M8 14h5', key: 'lines' }],
]);

/* Display options: three sliders, their knobs at x 14, 8 and 16. */
export const SlidersGlyph = createLucideIcon('factory-sliders', [
  ['path', { d: 'M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3', key: 'rails' }],
  ['path', { d: 'M14 2v4M8 10v4M16 18v4', key: 'knobs' }],
]);
