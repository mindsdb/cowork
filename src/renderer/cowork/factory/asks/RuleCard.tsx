import { useEffect, useId, useState, type ReactNode } from 'react';
import { presentableDiff } from '@codemirror/merge';
import { useTranslation } from '../../../lib/i18n';
import { DecisionTray } from '../../code/DecisionTray';
import Button from '../../components/ui/Button';
import { CodeChip, InlineCode } from '../../components/InlineCode';
import { Checkbox } from '../../components/ui/Checkbox';
import { Modal, ModalBody, ModalHeader } from '../../components/ui/Modal';
import { readFactoryRoute } from '../factoryRead';
import { record, text } from '../health/parseHelpers';
import { useNow } from '../inbox/useNow';
import type { AnswerAsk } from '../start/ProposalStart';
import { AskRefusal } from './AskRefusal';
import { askRoute } from './askRoute';
import { repositoryName } from './repositoryName';
import { NO_RULE_ITEMS, addRuleItems, ruleItemKind, ruleItemTotal, ruleItemsPhrase } from './ruleItemCounts';
import { RULE_KINDS, type FactoryAsk, type RuleItem, type RuleKind } from './types';
import './rule-card.css';

interface RuleCardProps {
  ask: FactoryAsk;
  agentName?: string;
  agentEnded: boolean;
  onAnswer: AnswerAsk;
  onUndo: (askId: string) => Promise<void>;
  onOpenMemories?: () => void;
  /** The tier keys of the repositories the page lists, such as a work item's.
      A fact names its repository's owner too when one of these, or another
      fact's repository, has the same name. */
  repositoryKeys?: readonly string[];
}

interface DraftRule {
  selected: boolean;
  editing: boolean;
  text: string;
  kind: RuleKind | null;
}

function replacement(oldText: string, newText: string) {
  const oldParts: ReactNode[] = [];
  const newParts: ReactNode[] = [];
  let oldPos = 0;
  let newPos = 0;
  for (const { fromA, toA, fromB, toB } of presentableDiff(oldText, newText)) {
    oldParts.push(oldText.slice(oldPos, fromA), <del key={fromA}>{oldText.slice(fromA, toA)}</del>);
    newParts.push(newText.slice(newPos, fromB), <ins key={fromB}>{newText.slice(fromB, toB)}</ins>);
    oldPos = toA;
    newPos = toB;
  }
  return { oldParts: [...oldParts, oldText.slice(oldPos)], newParts: [...newParts, newText.slice(newPos)] };
}

function QuotedTurn({ askId, index, rule, agent, onClose }: {
  askId: string; index: number; rule: RuleItem; agent: string; onClose: () => void;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const heading = useId();
  const [turn, setTurn] = useState<{ prompt: string; at: string; offset: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      try {
        const result = await readFactoryRoute(askRoute(askId, `rules/${index}/source`), signal);
        if (result.kind !== 'body') throw new Error('Turn unavailable');
        const body = record(result.body);
        const prompt = text(body.prompt);
        const at = text(body.at);
        if (body.turn_id !== rule.quote_turn_id || !Number.isFinite(Date.parse(at))) throw new Error('Unexpected turn');
        const quote = rule.quote ?? '';
        const { quote_start: start, quote_end: end } = body;
        let offset = -1;
        if (typeof start === 'number' && typeof end === 'number' && Number.isInteger(start) && Number.isInteger(end)) {
          const points = Array.from(prompt);
          if (start >= 0 && end > start && end <= points.length && points.slice(start, end).join('') === quote) {
            offset = points.slice(0, start).join('').length;
          }
        } else if (quote && start == null && end == null && prompt.indexOf(quote) === prompt.lastIndexOf(quote)) {
          offset = prompt.indexOf(quote);
        }
        if (!signal.aborted) setTurn({ prompt, at, offset });
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    }
    void read();
    return () => controller.abort();
  }, [askId, index, rule.quote_turn_id, rule.quote, attempt]);
  const quote = rule.quote ?? '';
  const offset = turn?.offset ?? -1;
  return <Modal open onClose={onClose} labelledBy={heading} size="md">
    <ModalHeader id={heading} title={t('rules.turnTitle', { agent })}
      subtitle={turn ? new Date(turn.at).toLocaleString(i18n.language) : undefined} onClose={onClose} />
    <ModalBody>
      {turn ? <p className="factory-rule-source">{offset < 0 ? turn.prompt : <>
        {turn.prompt.slice(0, offset)}<mark>{quote}</mark>{turn.prompt.slice(offset + quote.length)}
      </>}</p> : failed ? <div role="alert">{t('rules.sourceFailed')} <Button size="sm" variant="subtle"
        onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>{t('load.retry')}</Button></div>
        : <p role="status">{t('load.loading')}</p>}
    </ModalBody>
  </Modal>;
}

export function RuleCard({ ask, agentName, agentEnded, onAnswer, onUndo, onOpenMemories, repositoryKeys }: RuleCardProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const [edits, setEdits] = useState<Record<number, DraftRule>>({});
  const [sourceIndex, setSourceIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [undone, setUndone] = useState(false);
  const rules = ask.rules ?? [];
  const agent = agentName || t('rules.agent');
  const draft = rules.map((rule, i) => edits[i] ?? { selected: true, editing: false, text: rule.text, kind: rule.rule_kind });
  const shownRepositories = [...(repositoryKeys ?? []), ...rules.flatMap(rule => rule.repo ? [rule.repo] : [])];
  const scopeLabel = (rule: RuleItem) => rule.scope === 'repository'
    ? t('rules.repository', { name: repositoryName(rule.repo, shownRepositories) }) : t('rules.' + rule.scope);
  const selectedItems = rules.filter(rule => rule.decision === 'save' || rule.decision === 'edit');
  const savedText = selectedItems.map(rule => `${rule.text} (${scopeLabel(rule)})`).join(' · ');
  // The receipt draws each item as the card did: a fact's code spans as chips, a rule as typed.
  const savedItems = selectedItems.map((rule, i) => <span key={i}>{i > 0 && ' · '}
    {rule.scope === 'repository' ? <InlineCode text={rule.text} /> : rule.text} ({scopeLabel(rule)})</span>);
  const savedCounts = addRuleItems(NO_RULE_ITEMS, selectedItems);
  const savedLabel = ruleItemTotal(savedCounts) > 1
    ? t('rules.savedItems', { items: ruleItemsPhrase(t, savedCounts, i18n.language) })
    : t({ rule: 'rules.saved', lesson: 'rules.savedLesson', fact: 'rules.savedFact' }[selectedItems[0] ? ruleItemKind(selectedItems[0]) : 'rule']);
  const pending = ask.rule_publication_pending === true;
  const unavailable = Boolean(ask.disconnected || ask.submitting || busy);
  const disabled = unavailable || !ask.answerable_in.includes('inbox');
  const patch = (i: number, fields: Partial<DraftRule>) =>
    setEdits(current => ({ ...current, [i]: { ...(current[i] ?? draft[i]), ...fields } }));

  async function perform(action: () => Promise<unknown>) {
    setBusy(true);
    setFailure(null);
    try {
      await action();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'unknown');
    } finally {
      setBusy(false);
    }
  }
  function answer(dropAll: boolean) {
    const items = draft.map((row, index) => {
      if (dropAll || !row.selected) return { index, decision: 'drop' as const };
      return { index, decision: 'save' as const,
        ...(row.text.trim() !== rules[index].text && { text: row.text.trim() }),
        ...(row.kind && row.kind !== rules[index].rule_kind && { rule_kind: row.kind }),
      };
    });
    return perform(() => onAnswer(ask.ask_id, { items }));
  }
  const errorKeys: Record<string, string> = {
    replaced_rule_changed: 'rules.replacementChanged', read_only_scope: 'rules.readOnlyScope',
    memory_off: 'rules.memoryOff', memory_slot_changed: 'rules.slotChanged',
    memory_slot_unreadable: 'rules.slotUnreadable', memory_publication_failed: 'rules.publishFailed',
    memory_publication_pending: 'rules.publishPending', repository_facts_full: 'rules.factsFull',
  };
  const failureMessage = (fallback: string) => failure && t(errorKeys[failure] ?? fallback);
  if (ask.state !== 'open') {
    if (!ask.undoAvailable || !ask.answered_at || undone ||
      new Date(ask.answered_at).toDateString() !== new Date(now).toDateString()) return null;
    return <div className="factory-rule-receipt" role="status">
      {savedLabel} {savedItems} <Button aria-label={[t('rules.undo'), savedText].filter(Boolean).join(' · ')} size="sm" variant="subtle" disabled={unavailable}
        onClick={() => void perform(async () => { await onUndo(ask.ask_id); setUndone(true); })}>{t('rules.undo')}</Button>
      {failure && <span role="alert">{failureMessage('rules.undoFailed')}</span>}
    </div>;
  }
  if (!rules.length) return null;
  const counts = addRuleItems(NO_RULE_ITEMS, rules);
  const { facts } = counts;
  const typed = counts.rules + counts.lessons;
  const heading = t('rules.headingItems', { agent, items: ruleItemsPhrase(t, counts, i18n.language) });
  const source = sourceIndex !== null && rules[sourceIndex];
  if (pending) return <article className="factory-rule-card" tabIndex={-1}>
    <p>{t('rules.publishPending')}</p><p>{savedItems}</p>
    <Button size="sm" disabled={disabled} onClick={() => void perform(() => onAnswer(ask.ask_id, { retry: true }))}>{t('load.retry')}</Button>
    {failure && <p role="alert">{failureMessage('rules.answerFailed')}</p>}
  </article>;
  return <article className="factory-rule-card" tabIndex={-1}>
    <DecisionTray label={heading} focusOnMount={false} actions={{
      primary: { label: t('rules.save'), disabled: disabled || !draft.some(r => r.selected) || draft.some(r => r.selected && (!r.text.trim() || Array.from(r.text.trim()).length > 2048)),
        onClick: () => void answer(false) },
      leading: <Button size="sm" disabled={disabled} onClick={() => void answer(true)}>{t('rules.drop')}</Button>,
    }}>
      <div className="factory-rule-card__head">
        <h3>{heading}</h3><span>{t(!facts ? 'rules.context' : typed ? 'rules.contextWithFacts' : 'rules.contextFacts')}</span>
        {/* Memories shows a fact read only, so a card with facts opens the page rather than offering to edit there. */}
        {onOpenMemories && <Button variant="link" onClick={onOpenMemories}>{t(facts ? 'rules.openMemories' : 'rules.memories')}</Button>}
      </div>
      {agentEnded && <p>{t(facts ? 'rules.endedWithFacts' : 'rules.ended', { agent })}</p>}
      {ask.messages_unchecked && <p>{t('rules.unchecked')}</p>}
      {rules.map((rule, i) => {
        const row = draft[i];
        const fact = rule.scope === 'repository';
        const textLabel = t(fact ? 'rules.factText' : 'rules.text');
        const tooLong = Array.from(row.text.trim()).length > 2048;
        /* A rule marks each word its replacement changes. A fact draws its code
           spans as chips instead, so the fact it replaces is struck whole. */
        const changes = rule.replaces && !fact ? replacement(rule.replaces, row.text) : null;
        const replaced = changes ? changes.oldParts : rule.replaces ? <del><InlineCode text={rule.replaces} /></del> : null;
        const time = rule.quote_at && new Intl.RelativeTimeFormat(i18n.language, { style: 'short' })
          .format(-Math.max(0, Math.floor((now - Date.parse(rule.quote_at)) / 60_000)), 'minute');
        const label = row.kind ? t('rules.' + row.kind) : t('rules.' + rule.slot);
        return <div key={i} className="factory-rule-item">
          <Checkbox size="sm" checked={row.selected} aria-label={row.text.trim() || textLabel} disabled={disabled}
            onCheckedChange={selected => patch(i, { selected })} />
          <div className="factory-rule-item__body">
            {/* A fact has no rule kind: its repository heads the row, as the R12-Rules board draws it. */}
            {fact && <span className="factory-rule-item__fact-scope" title={rule.repo ?? undefined}>{scopeLabel(rule)}</span>}
            <div className="factory-rule-item__line">
              {row.editing ? <>
                {!fact && rule.rule_kind && <select aria-label={t('rules.kind')} value={row.kind ?? ''} disabled={disabled}
                  onChange={event => { const kind = RULE_KINDS.find(k => k === event.target.value); if (kind) patch(i, { kind }); }}>
                  {RULE_KINDS.map(kind => <option key={kind} value={kind}>{t('rules.' + kind)}</option>)}
                </select>}
                <input aria-label={textLabel} value={row.text} disabled={disabled} aria-invalid={tooLong}
                  onChange={event => patch(i, { text: event.target.value })} />
              </> : <>{!fact && <span className="factory-rule-item__kind">{rule.replaces_kind && rule.replaces_kind !== row.kind ? <ins>{label}</ins> : label}</span>}<span>{fact ? <InlineCode text={row.text} /> : changes?.newParts ?? row.text}</span></>}
              <Button variant="link" className="factory-rule-item__edit" disabled={disabled}
                onClick={() => patch(i, { editing: !row.editing })}>{t(row.editing ? 'rules.done' : 'rules.edit')}</Button>
            </div>
            {tooLong && <p role="alert">{t(fact ? 'rules.tooLongFact' : 'rules.tooLong')}</p>}
            {fact ? <p className="factory-rule-item__command">{rule.command
              ? <><span>{t('rules.fromCommand')}</span><CodeChip>{rule.command}</CodeChip></> : t('rules.commandNotRecorded')}</p>
              : rule.quote && <blockquote>{rule.quote}</blockquote>}
            {(!fact || replaced) && <div className="factory-rule-item__meta">
              {rule.learned_by_anton ? <span>{t('rules.anton')}</span> : rule.quote_turn_id && <Button variant="link" onClick={() => setSourceIndex(i)}>
                {t('rules.turnTitle', { agent })}{time && <> · {time}</>}
              </Button>}
              {!fact && <span className="factory-rule-item__scope">{scopeLabel(rule)}</span>}
              {!fact && <span>{t('rules.reach')}</span>}
              {replaced && <span className="factory-rule-item__replaces">{t('rules.replaces', { text: '' })}
                {rule.replaces_kind && <>{rule.replaces_kind !== row.kind ? <del>{t('rules.' + rule.replaces_kind)}</del> : t('rules.' + rule.replaces_kind)}{' '}</>}{replaced}</span>}
            </div>}
          </div>
        </div>;
      })}
      <AskRefusal ask={ask} />
      {failure && <p role="alert">{failureMessage('rules.answerFailed')}</p>}
    </DecisionTray>
    {source && sourceIndex !== null && <QuotedTurn askId={ask.ask_id} index={sourceIndex} rule={source} agent={agent} onClose={() => setSourceIndex(null)} />}
  </article>;
}
