/*
 * What Capture reads in a to-do's title as the user types it: "tomorrow" sets
 * the due date, "#<project>" picks the project, and a ticket number such as
 * NW-128 becomes the to-do's ticket. The first two leave the title; the
 * ticket number stays in it, since it names what the to-do is about.
 */
import { TODO_TICKET_REF } from '../../../../shared/factory-contract';
import { calendarDate } from '../inbox/inboxLabels';

/** A project the title's "#<project>" may name. */
export interface CaptureProjectName {
  readonly id: string;
  readonly name: string;
}

export interface ParsedCaptureTitle {
  /** The title with "tomorrow" and the matched "#<project>" taken out. */
  readonly title: string;
  /** The local calendar date "tomorrow" names, as "2026-12-15". */
  readonly due: string | null;
  readonly projectId: string | null;
  readonly ticketRef: string | null;
  /** The words that left the title, in order: where each sits in the text. */
  readonly read: readonly CaptureTitleWord[];
}

/** A word of the text, from `start` up to `end`, as offsets into it. */
export interface CaptureTitleWord {
  readonly start: number;
  readonly end: number;
}

/* Punctuation a word can carry that isn't part of it, as in "tomorrow." or
   "(NW-128)". */
const LEADING = /^[([{"'“‘]+/;
const TRAILING = /[)\]}"'”’.,;:!?]+$/;

function bare(token: string): string {
  return token.replace(LEADING, '').replace(TRAILING, '');
}

/* A project name as a tag writes it: lowercase, its spaces as hyphens. */
function tagOf(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-');
}

/* The local day after `today`. */
function nextDay(today: Date): string {
  return calendarDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime());
}

export function parseCaptureTitle(
  text: string,
  { projects, today }: { projects: readonly CaptureProjectName[]; today: Date },
): ParsedCaptureTitle {
  let due: string | null = null;
  let projectId: string | null = null;
  let ticketRef: string | null = null;
  const kept: string[] = [];
  const read: CaptureTitleWord[] = [];
  for (const match of text.matchAll(/\S+/g)) {
    const token = match[0];
    const word = bare(token);
    const at = { start: match.index, end: match.index + token.length };
    if (word.toLowerCase() === 'tomorrow') {
      due = nextDay(today);
      read.push(at);
      continue;
    }
    if (projectId === null && word.startsWith('#') && word.length > 1) {
      const tag = word.slice(1).toLowerCase();
      const project = projects.find(candidate => tagOf(candidate.name) === tag);
      if (project) {
        projectId = project.id;
        read.push(at);
        continue;
      }
    }
    if (ticketRef === null && TODO_TICKET_REF.test(word)) ticketRef = word;
    kept.push(token);
  }
  return { title: kept.join(' '), due, projectId, ticketRef, read };
}
