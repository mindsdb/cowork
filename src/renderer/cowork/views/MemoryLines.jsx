// What agents learned, drawn as the lines of its file on the Memories page:
// a repository's facts, and a Project's Lessons file with the source of each
// lesson Cowork saved. Each line with a recorded source carries it, and
// Remove where the person may change the file.

import { useRef, useState } from 'react';
import { CodeChip, InlineCode } from '../components/InlineCode';
import { removeProjectLesson, removeRepositoryFact } from '../lib/repositoryMemory';
import { dayAndTime } from '../lib/formatTime';
import { lessonLines, normalizedLesson } from '../lib/lessonLines';
import { TEXT_SLOT, withTextSlot } from '../lib/textSlot';
import { productName } from '../../lib/deploymentBrand';
import { STOCK_SHORT_NAME } from '../../../shared/product-name';
import { shortWorkItemId } from '../../../shared/factory-worktree';
import { useTranslation } from '../../lib/i18n';
import './memory-lines.css';

const PRODUCT_NAME = productName(STOCK_SHORT_NAME);

/* A Project's lessons file as its lines, as the R12-Lessons board draws it: a
   lesson whose source the sidecar keeps carries it on a row under it, with
   "Saved automatically" when Autopilot saved it, and Remove when the person
   may change the file. Headings, notes and lessons with no recorded source
   stay as the file holds them. After a Remove, focus moves to the nearest
   other Remove, or to the list when none is left, so a keyboard user stays in
   the file. A Remove that ends after the file closed moves no focus. */
export function ProjectLessonsFile({ markdown, project, canRemove, onRemoved }) {
  const { t } = useTranslation('library');
  const list = useRef(null);
  const removed = (button) => {
    const neighbor = neighborRemove(button.closest('li'));
    const last = !neighbor && button.isConnected;
    if (neighbor) neighbor.focus();
    else if (last) list.current?.focus();
    onRemoved(last);
  };
  const sources = new Map(project.lessons.map(lesson => [normalizedLesson(lesson.text), lesson]));
  const lines = lessonLines(markdown).filter(({ line }) => line.trim());
  // Each line keys by its text and how often that text came before it, so a
  // line that moves up after a removal keeps its own state, not the removed one's.
  const seen = new Map();
  const keyOf = (line) => {
    const occurrence = seen.get(line) ?? 0;
    seen.set(line, occurrence + 1);
    return `${occurrence}:${line}`;
  };
  return (
    <ul ref={list} tabIndex={-1} className="memory-lines" aria-label={t('memory.repository.lessons')}>
      {lines.map(({ line, lesson: text }) => {
        const key = keyOf(line);
        if (text === null) return <li key={key} className="memory-line memory-line--plain">{line}</li>;
        const lesson = sources.get(normalizedLesson(text));
        return (
          <LearnedItem key={key} text={text} source={lesson?.source ?? null} lesson
            remove={lesson && canRemove ? () => removeProjectLesson(project.project_id, lesson.id) : null} onRemoved={removed} />
        );
      })}
    </ul>
  );
}


/* The Remove of the nearest line after a removed one that has one, or else
   of the nearest before it. */
function neighborRemove(item) {
  for (const step of ['nextElementSibling', 'previousElementSibling']) {
    for (let node = item?.[step]; node; node = node[step]) {
      const button = node.querySelector('.memory-line__remove');
      if (button) return button;
    }
  }
  return null;
}


/* One repository's facts on its page, read only: each can be removed, never
   edited here. After a Remove, or one that finds the fact gone already, focus
   moves to the next fact's Remove, or to the one before it after the last
   fact, so a keyboard user stays in the list. With no fact left, it moves to
   the empty list's line. Unread facts draw nothing. */
export function RepositoryFacts({ repository, name, onRead }) {
  const { t } = useTranslation('library');
  const focusEmpty = useRef(false);

  const removed = (button) => {
    const neighbor = neighborRemove(button.closest('li'));
    if (neighbor) neighbor.focus();
    else if (button.isConnected) focusEmpty.current = true;
    onRead();
  };

  // Mounts in place of the list once a read drops its last fact.
  const focusWhenEmptied = (node) => {
    if (!node || !focusEmpty.current) return;
    focusEmpty.current = false;
    node.focus();
  };

  if (repository.unreadable) {
    return (
      <div className="memory-lines">
        <div role="status" className="memory-lines__empty">
          {t('memory.repository.unreadable', { product: PRODUCT_NAME })}
        </div>
      </div>
    );
  }
  if (!repository.facts) return null;
  if (repository.facts.length === 0) {
    return (
      <div className="memory-lines">
        <div ref={focusWhenEmptied} tabIndex={-1} className="memory-lines__empty">{t('memory.repository.noFacts')}</div>
      </div>
    );
  }
  return (
    <ul className="memory-lines" aria-label={t('memory.scope.repository', { name })}>
      {repository.facts.map(fact => (
        <LearnedItem key={fact.id} text={fact.text} source={fact.source}
          remove={() => removeRepositoryFact(repository.key, fact.id)} onRemoved={removed} />
      ))}
    </ul>
  );
}

/* A repository fact or a project lesson, as one line of its file, with its
   source under it on one row as the R12 boards draw it: "Saved automatically"
   when Autopilot saved it, then "<agent> on <work item> · <time> · from
   <command>", then Remove when it can be removed. A line with no recorded
   source has no row. A removed one's Remove stays held until the next read
   drops it, so a second click can't send the removal again. It is held with
   aria-disabled rather than disabled, since a disabled button loses keyboard
   focus and doesn't get it back. */
function LearnedItem({ text, source, lesson = false, remove: removeOne, onRemoved }) {
  const { t } = useTranslation('library');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const remove = async (event) => {
    if (pending) return;
    const button = event.currentTarget;
    setPending(true);
    setFailed(false);
    try {
      await removeOne();
    } catch (error) {
      // A 404 says the line, or its whole file, is gone already, after a
      // change to the file this page never heard about: the same end as a
      // Remove. Any other failure keeps the line and asks for another try.
      if (error?.message !== '404') {
        setPending(false);
        setFailed(true);
        return;
      }
    }
    onRemoved(button);
  };

  return (
    <li className="memory-line">
      <span className="memory-line__text"><InlineCode text={text} /></span>
      {source && (
        <div className="memory-line__meta">
          {source.saved_by === 'automatically' && (
            <span className="memory-line__tag">{t('memory.repository.savedAutomatically')}</span>
          )}
          <span className="memory-line__source" title={learnedSourceText(t, source)}><LearnedSource source={source} /></span>
          {removeOne && (
            <button
              type="button"
              className="memory-line__remove"
              aria-label={t(lesson ? 'memory.repository.removeLessonLabel' : 'memory.repository.removeLabel', { text })}
              aria-disabled={pending || undefined}
              onClick={remove}
            >{t('memory.repository.remove')}</button>
          )}
        </div>
      )}
      {failed && <span role="alert" className="memory-line__error">
        {t(lesson ? 'memory.repository.removeLessonFailed' : 'memory.repository.removeFailed')}
      </span>}
    </li>
  );
}

/* Where a line came from: "<agent> on <work item>", or "Added outside
   Cowork", then the time and the command it ran. Only the lead truncates, so
   the time and the command stay in view; the title keeps the whole text. */
function learnedSourceParts(t, source) {
  const at = (source.at && dayAndTime(source.at)) || null;
  if (source.saved_by === 'outside') {
    return { lead: t('memory.repository.outside', { product: PRODUCT_NAME }), at, command: null };
  }
  const workItem = source.work_item_title ?? (source.work_item_id && shortWorkItemId(source.work_item_id));
  const lead = source.agent && workItem ? t('memory.repository.origin', { agent: source.agent, workItem })
    : source.agent ?? workItem ?? null;
  return { lead, at, command: source.command ?? null };
}

function learnedSourceText(t, source) {
  const { lead, at, command } = learnedSourceParts(t, source);
  return [lead, at, command && t('memory.repository.fromCommand', { command })].filter(Boolean).join(' · ');
}

function LearnedSource({ source }) {
  const { t } = useTranslation('library');
  const { lead, at, command } = learnedSourceParts(t, source);
  const rest = [at, command].some(Boolean);
  return (
    <>
      {lead && <span className="memory-line__lead">{lead}</span>}
      {rest && (
        <span className="memory-line__rest">
          {lead && ' · '}{at}{at && command && ' · '}
          {command && withTextSlot(t('memory.repository.fromCommand', { command: TEXT_SLOT }),
            <CodeChip>{command}</CodeChip>)}
        </span>
      )}
    </>
  );
}
