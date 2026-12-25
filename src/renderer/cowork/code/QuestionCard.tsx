import { useState } from 'react';
import Input from '../components/ui/Input';
import OptionList from '../components/OptionList';
import type { PendingQuestion } from './api';
import DecisionCard from '../components/DecisionCard';
import './task-control.css';
import { useTranslation } from '../../lib/i18n';

/**
 * A single question sends on the click that picks an option. Continue is there
 * only for what a click can't finish: several questions, or a typed answer.
 */
export function QuestionCard({ pending, busy, onAnswer }: {
  pending: PendingQuestion;
  busy: boolean;
  onAnswer: (answers: Record<string, string[]>) => Promise<void>;
}) {
  const { t } = useTranslation('code');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const questions = pending.questions.map(question => {
    const options = question.isSecret ? [] : (question.options ?? []).map(({ label, description }) => ({ value: label, detail: description }));
    return { ...question, options, picked: options.some(option => option.value === answers[question.id]), typed: question.isSecret || question.isOther || !options.length };
  });
  const single = questions.length === 1;
  const complete = questions.every(question => !!answers[question.id]?.trim());
  const send = async (values: Record<string, string>) => {
    if (busy) return;
    setError('');
    try {
      await onAnswer(Object.fromEntries(questions.map(question => [question.id, [values[question.id].trim()]])));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('question.error'));
    }
  };
  const answer = (id: string, value: string, sends = false) => {
    const next = { ...answers, [id]: value };
    setAnswers(next);
    if (sends) void send(next);
  };
  return <DecisionCard
    className="mt-5"
    takesFocus
    label={t('question.label')}
    question={!single && t('question.kind', { count: questions.length })}
    error={error}
    onSubmit={() => { if (complete) void send(answers); }}
    actions={single && !questions[0].typed ? null
      : { primary: { label: busy ? t('question.sending') : t('question.continue'), type: 'submit', disabled: busy || !complete } }}
  >
    {questions.map(question => <fieldset key={question.id} disabled={busy} className="code-question">
      <legend id={`${pending.id}-${question.id}-legend`}>{question.question}</legend>
      {question.options.length > 0 && <OptionList labelledBy={`${pending.id}-${question.id}-legend`} disabled={busy}
        options={question.options} selected={question.picked ? [answers[question.id]] : []}
        onPick={value => answer(question.id, value, single)} />}
      {question.typed && <label className="code-question__custom">
        <span>{question.isSecret ? t('question.privateAnswer') : question.options.length ? t('question.ownAnswer') : t('question.yourAnswer')}</span>
        <Input type={question.isSecret ? 'password' : 'text'} autoComplete="off" maxLength={8000}
          value={question.picked ? '' : answers[question.id] || ''}
          onChange={value => answer(question.id, value)} />
      </label>}
    </fieldset>)}
  </DecisionCard>;
}
