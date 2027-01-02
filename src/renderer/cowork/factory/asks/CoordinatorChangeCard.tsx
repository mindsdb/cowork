/*
 * The coordinator's change card in its panel, as the R6-A board draws it
 * before Apply and C-Change after. Before the answer: "Changes · Needs you",
 * one row per change with its checkbox, its sentence and its line on what it
 * does, then Dismiss and Apply selected, which ⌘↵ sends too. After it:
 * "Applied, 1 of 2" over each applied row with a check and when it applied,
 * with Undo while its field still holds the applied value, each refused row
 * with a cross and its reason, and each row left unticked as skipped.
 *
 * After an Undo, the row's check turns to a grey undo arrow and its second
 * line says what the field holds again (C-Change-Undone). A work item's page
 * shows the same Undo (WorkItemChangeReceipts, C-Change-WorkItem). Both
 * copies read one store (changeUndo.ts), so an Undo from either shows in
 * both.
 */
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Undo2, X } from 'lucide-react';
import { CARD_CHANGED } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { ActionBar, shortcutHint } from '../../components/ui/ActionBar';
import Button from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import type { InboxEntry } from '../inbox/inboxModel';
import { useNow } from '../inbox/useNow';
import type { AnswerAsk } from '../start/ProposalStart';
import {
  appliedWhen, changeEffect, changeLine, changeRefusalText, hasChangeResults, receiptLine, undoableRow, undoneLine, undoOffered, undoPatch,
  type ChangeTitle, type UndoableChange,
} from './changeCard';
import { undoChange, useChangeUndo } from './changeUndo';
import { answerableNow, type FactoryAsk, type WorkItemChange } from './types';
import { AskAnswerRefused } from './useFactoryAsks';
import '../parts/parts.css';
import './change-card.css';

export interface CoordinatorChangeCardProps {
  ask: FactoryAsk;
  onAnswer: AnswerAsk;
  titleOf: ChangeTitle;
  /* The Inbox's entries from the same snapshot, for where a new priority puts a work item. */
  entries: readonly InboxEntry[];
  /* The snapshot shows the card's coordinator ended, or no longer lists it. */
  coordinatorEnded: boolean;
}

/* Apply selected's keys, which the button shows as ⌘↵, as C-Change-Ended draws it. */
const APPLY_KEYS = 'Meta+Enter';

/* Why the last answer didn't go: the card gained a row after it drew, so
   nothing applied and the card waits for another click, or the send failed. */
type AnswerProblem = 'changed' | 'failed';

export function CoordinatorChangeCard({ ask, onAnswer, titleOf, entries, coordinatorEnded }: CoordinatorChangeCardProps) {
  const { t } = useTranslation('factoryInbox');
  const rowIds = useId();
  /* The user's own ticks, by row; a row the user never touched shows its
     default, so a row the coordinator added since keeps its own. */
  const [ticks, setTicks] = useState<ReadonlyMap<number, boolean>>(() => new Map());
  /* The answer this copy sent. After Apply, a card that closed before its
     results arrived keeps its rows until they do, and the results take the
     focus. */
  const [sent, setSent] = useState<'apply' | 'dismiss' | null>(null);
  const [problem, setProblem] = useState<AnswerProblem | null>(null);
  const rows = ask.changes ?? [];
  if (ask.state !== 'open' && hasChangeResults(ask)) return <AnsweredChangeCard ask={ask} titleOf={titleOf} takeFocus={sent === 'apply'} />;
  /* Dismissed, or closed with nothing applied. */
  if (ask.state !== 'open' && sent !== 'apply') return null;

  const ticked = rows.map((row, index) => ticks.get(index) ?? row.selected);
  const ready = ask.state === 'open' && answerableNow(ask) && sent === null;
  const canApply = ready && ticked.some(Boolean);

  async function send(apply: boolean) {
    setProblem(null);
    setSent(apply ? 'apply' : 'dismiss');
    try {
      await onAnswer(ask.ask_id, { items: rows.map((_, index) => ({ index, apply: apply && ticked[index] })) });
    } catch (error) {
      setSent(null);
      setProblem(error instanceof AskAnswerRefused && error.status === 409 && error.bodyReason === CARD_CHANGED ? 'changed' : 'failed');
    }
  }

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || !canApply) return;
    if (event.key !== 'Enter' || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat) return;
    event.preventDefault();
    event.stopPropagation();
    void send(true);
  }

  /* The card's keys bubble to the wrapper, which only catches them. */
  return <div role="presentation" className="contents" onKeyDown={keyDown}>
    <section role="group" aria-label={t('changes.label')} className="factory-change-card">
      <h3>{t('changes.heading')}</h3>
      {coordinatorEnded && <p className="factory-change-card__note">{t('changes.ended')}</p>}
      <ul className="factory-change-card__rows">
        {rows.map((row, index) => {
          const effect = changeEffect(t, row, entries);
          return <li key={index} className="factory-change-row">
            <Checkbox size="sm" checked={ticked[index]} disabled={!ready} aria-labelledby={`${rowIds}-${index}`}
              aria-describedby={effect ? `${rowIds}-${index}-effect` : undefined}
              onCheckedChange={checked => setTicks(current => new Map(current).set(index, checked))} />
            <span className="factory-change-row__text">
              <span id={`${rowIds}-${index}`}>{changeLine(t, row, 'propose', titleOf)}</span>
              {effect && <small id={`${rowIds}-${index}-effect`}>{effect}</small>}
            </span>
          </li>;
        })}
      </ul>
      {problem && <p role="alert" className="factory-change-card__problem">
        {problem === 'changed' ? t('changes.changed') : t('asks.answerFailed', { ns: 'factory' })}
      </p>}
      <ActionBar
        secondary={{ label: t('changes.dismiss'), outlined: true, disabled: !ready, busy: sent === 'dismiss',
          onClick: () => { void send(false); } }}
        primary={{ label: <>{t('changes.apply')}<span className="factory-change-card__keys" aria-hidden="true">{shortcutHint(APPLY_KEYS)}</span></>,
          shortcut: APPLY_KEYS, disabled: !canApply, busy: sent === 'apply',
          onClick: () => { void send(true); } }} />
    </section>
  </div>;
}

/* The card once answered, from the snapshot's `recent_change_cards`. The
   heading counts the applied rows of the ticked ones. After this copy's
   Apply the results take the focus the Apply button had. */
function AnsweredChangeCard({ ask, titleOf, takeFocus }: { ask: FactoryAsk; titleOf: ChangeTitle; takeFocus: boolean }) {
  const { t } = useTranslation('factoryInbox');
  const now = useNow();
  const card = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (takeFocus && (!active || active === document.body || !active.isConnected)) card.current?.focus();
  }, [takeFocus]);
  const rows = ask.changes ?? [];
  const applied = rows.filter(row => row.outcome === 'applied').length;
  const ticked = rows.filter(row => row.outcome === 'applied' || row.outcome === 'refused').length;
  return <section ref={card} tabIndex={-1} role="group" aria-label={t('changes.appliedLabel')} className="factory-change-card" data-answered="">
    <h3>{t('changes.applied', { applied, total: ticked })}</h3>
    <ul className="factory-change-card__rows">
      {rows.map((row, index) => row.outcome === 'applied'
        ? <AppliedRow key={index} card={ask} index={index} row={row} now={now} titleOf={titleOf} />
        : <li key={index} className="factory-change-row" data-outcome={row.outcome ?? 'skipped'}>
          <span className="factory-change-row__mark" aria-hidden="true">{row.outcome === 'refused' && <X size={14} strokeWidth={1.8} />}</span>
          <span className="factory-change-row__text">
            {changeLine(t, row, row.outcome === 'refused' ? 'couldnt' : 'propose', titleOf)}
            <small>{row.outcome === 'refused' ? changeRefusalText(t, row.refusal) : t('changes.skipped')}</small>
          </span>
        </li>)}
    </ul>
  </section>;
}

interface AppliedRowProps {
  card: FactoryAsk;
  index: number;
  row: WorkItemChange;
  now: number;
}

/* An applied row: a green check, or a grey undo arrow once its Undo went
   through, with "Made …" over its status. */
function AppliedRow(props: AppliedRowProps & { titleOf: ChangeTitle }) {
  const { t } = useTranslation('factoryInbox');
  const undone = useChangeUndo(props.card.ask_id, props.index)?.kind === 'undone';
  const line = changeLine(t, props.row, 'made', props.titleOf);
  return <li className="factory-change-row" data-outcome="applied" data-undone={undone || undefined}>
    <span className="factory-change-row__mark" aria-hidden="true">
      {undone ? <Undo2 size={14} strokeWidth={1.8} /> : <Check size={14} strokeWidth={2.2} />}
    </span>
    <span className="factory-change-row__text">{line}<small><AppliedStatus {...props} line={line} /></small></span>
  </li>;
}

/* What an applied row says under its change: when it applied, with Undo
   while its field still holds the applied value; once an Undo went through,
   when, and what the field holds again; or why an Undo didn't, keeping Undo
   only when a later try can fix it. Its wrapper stays in every state, so the
   focus an Undo leaves lands on it. */
function AppliedStatus({ card, index, row, now, line }: AppliedRowProps & { line: string }) {
  const { t } = useTranslation('factoryInbox');
  const state = useChangeUndo(card.ask_id, index);
  const status = useRef<HTMLSpanElement>(null);
  const hadFocus = useRef(false);
  const undone = state?.kind === 'undone' ? state : null;
  useLayoutEffect(() => {
    if (!undone || !hadFocus.current) return;
    hadFocus.current = false;
    status.current?.focus();
  }, [undone]);
  const patch = undoPatch(row);
  const failed = state?.kind === 'failed' ? state.failure : null;
  const offered = patch !== null && undoOffered(card, index, row) && (failed === null || failed === 'unanswered');
  const undo = () => {
    if (!patch) return;
    hadFocus.current = true;
    void undoChange(card.ask_id, index, row.work_item_id, patch);
  };
  return <span ref={status} tabIndex={-1} className="factory-change-status">
    {undone && undoableRow(row) ? undoneLine(t, row, undone.at, now) : <>
      {appliedWhen(t, card, now)}
      {offered && <> · <Button variant="link" aria-label={t('changes.undoLabel', { change: line })}
        aria-disabled={state?.kind === 'sending' || undefined} onClick={undo}>{t('changes.undo')}</Button></>}
      {failed && <span role="alert"> · {failed === 'fixed' ? changeRefusalText(t, 'work_kind_fixed')
        : t(failed === 'unanswered' ? 'changes.undoFailed' : 'changes.undoRefused')}</span>}
    </>}
  </span>;
}

export interface WorkItemChangeReceiptsProps {
  /* The snapshot's recent change cards. */
  cards: readonly FactoryAsk[];
  workItemId: string;
}

/** A work item page's copy of each applied row on that work item whose Undo
 * still shows, or that an Undo touched in this window, as C-Change-WorkItem
 * draws it: a green check, "The coordinator made this high priority", and
 * "Applied just now · Undo" under it. */
export function WorkItemChangeReceipts({ cards, workItemId }: WorkItemChangeReceiptsProps) {
  const now = useNow();
  const rows = cards.flatMap(card => (card.changes ?? []).flatMap((row, index) =>
    row.work_item_id === workItemId && undoableRow(row) ? [{ card, row, index }] : []));
  return <div className="factory-change-receipts empty:hidden">
    {rows.map(({ card, row, index }) => <ChangeReceipt key={JSON.stringify([card.ask_id, index])}
      card={card} index={index} row={row} now={now} />)}
  </div>;
}

function ChangeReceipt(props: AppliedRowProps & { row: UndoableChange }) {
  const { t } = useTranslation('factoryInbox');
  const state = useChangeUndo(props.card.ask_id, props.index);
  if (!state && !undoOffered(props.card, props.index, props.row)) return null;
  const line = receiptLine(t, props.row);
  return <div role="group" aria-label={t('changes.receiptLabel')} className="factory-change-receipt"
    data-undone={state?.kind === 'undone' || undefined}>
    <span className="factory-change-receipt__mark" aria-hidden="true">
      {state?.kind === 'undone' ? <Undo2 size={14} strokeWidth={1.8} /> : <Check size={14} strokeWidth={2.2} />}
    </span>
    <span className="factory-change-receipt__text"><b>{line}</b><AppliedStatus {...props} line={line} /></span>
  </div>;
}
