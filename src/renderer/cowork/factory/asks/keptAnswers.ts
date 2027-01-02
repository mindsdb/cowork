/*
 * The window's check of a kept card's Answer before desktop main writes its
 * send record. It applies the rules of the sidecar's claim (claim_kept_line
 * in cowork-server's cowork/factory/kept_asks.py, which takes the question
 * rules of validate_answer in cowork/factory/ask_answers.py), so the card
 * keeps Send answer off for any answer the sidecar would refuse with
 * `invalid_argument`. factory-contract.test.ts runs one table of answers
 * through both checks.
 */
import { wellFormedText } from '../../../../shared/factory-send-queue';
import type { KeptAnswerItem } from '../../../../shared/factory-contract';
import type { AskQuestion, QuestionReply } from './types';

/** How many code points the answers' typed text holds, as Python's len()
 * counts the sidecar's `answer_max_chars`. */
export function keptTypedChars(answers: readonly Pick<KeptAnswerItem, 'text'>[]): number {
  return answers.reduce((total, item) => total + (item.text === undefined ? 0 : Array.from(item.text).length), 0);
}

/* One answer item as AnswerItem takes it: options or a typed text, not
   both and not neither, a text with words, and each option once. */
function itemShaped(item: KeptAnswerItem): boolean {
  const typed = item.text !== undefined;
  if (!Number.isSafeInteger(item.index) || item.index < 0) return false;
  if ((item.values.length > 0) === typed) return false;
  if (typed && (!wellFormedText(item.text) || !item.text.trim())) return false;
  return new Set(item.values).size === item.values.length;
}

/** Whether `answers` answers the kept card's `questions` as the sidecar's
 * claim takes them: at least one item, at most one per question, only the
 * card's questions, at most one option on a single-select question, only
 * the question's own option labels, typed text only where the question
 * takes it, and at most `maxChars` code points of typed text in all. A kept
 * card may leave a question unanswered, and its line leaves it out. */
export function keptAnswersValid(questions: readonly AskQuestion[], answers: readonly KeptAnswerItem[], maxChars: number): boolean {
  if (!answers.length || !answers.every(itemShaped)) return false;
  if (new Set(answers.map(item => item.index)).size !== answers.length) return false;
  const answerable = answers.every((item) => {
    /* itemShaped holds the index at 0 or more. */
    const question = questions.at(item.index);
    if (!question) return false;
    if (!question.multi_select && item.values.length > 1) return false;
    const labels = new Set(question.options.map(option => option.label));
    if (item.values.some(value => !labels.has(value))) return false;
    return item.text === undefined || question.options.length === 0 || question.is_other;
  });
  return answerable && keptTypedChars(answers) <= maxChars;
}

/** The card's replies as the kept line carries them, in the questions'
 * order: each answered question's picked labels, or its typed text when it
 * has no picks. A question with neither is left out. */
export function keptAnswerItems(replies: readonly QuestionReply[], questions: readonly AskQuestion[]): KeptAnswerItem[] {
  return questions.flatMap((_, index): KeptAnswerItem[] => {
    const reply = replies.find(item => item.index === index);
    if (!reply) return [];
    if (reply.values.length > 0) return [{ index, values: reply.values }];
    return reply.text?.trim() ? [{ index, values: [], text: reply.text }] : [];
  });
}
