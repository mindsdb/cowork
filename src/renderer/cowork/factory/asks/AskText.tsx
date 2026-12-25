/*
 * The parts an ask card draws its text and options with, which the live
 * card (FactoryAskCard) and a kept card (KeptAskCard) share.
 */
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { useTranslation } from '../../../lib/i18n';
import { textUnderOneLine } from '../../../../shared/factory-one-line';
import type { AskOption } from './types';

/* An option's label, with the Codex engine's description of it on a second
   line. The control takes its accessible name from the label alone
   (optionNaming), and the description becomes its accessible description. */
export function OptionText({ id, option, suggested }: { id: string; option: AskOption; suggested: boolean }) {
  const { t } = useTranslation('factory');
  return <span className="factory-ask__option">
    {suggested
      ? <span><span id={id}>{option.label}</span><span id={id + '-suggested'} className="factory-start__suggested">{t('startBox.suggested')}</span></span>
      : <span id={id}>{option.label}</span>}
    {option.description && <small id={id + '-description'}>{option.description}</small>}
  </span>;
}

/* The control's accessible name is the option's label alone; the Suggested
   tag the agent's question put on it and the option's description describe it. */
export function optionNaming(id: string, option: AskOption, suggested: boolean) {
  const described = [suggested && id + '-suggested', option.description && id + '-description'].filter(Boolean).join(' ');
  return { 'aria-labelledby': id, 'aria-describedby': described || undefined };
}

/* A hand-off's, a plan's or a question's text as Markdown, with its line
   breaks as written: in a row's Details, in History's, and on the card under
   the one line of a hand-off or a question. Sign off adds a hand-off's text to
   the work item's description as written, so the words Markdown would hide
   show as text (MarkdownContent's asWritten): raw HTML, link definitions,
   footnotes, images, link targets and titles, code fence labels, every table
   cell and formulas as text. A code line past the box's edge is marked.
   `headingShift` moves the text's headings under the view's own: 3 on the
   card, under its h3 question, and 1 in a Details popup, under its h2
   title. */
export function AskText({ text, headingShift }: { text: string; headingShift: number }) {
  return <MarkdownContent text={text} softBreaks neutralizeLoopback enableForms={false} enableCharts={false}
    asWritten codeOverflowCue headingShift={headingShift} />;
}

/* The text under the legend of one question in a set, as the card draws it
   under its own heading. Null when the legend says all of it. */
export function LegendText({ text }: { text: string }) {
  const under = textUnderOneLine(text);
  return under && <div className="factory-ask-details__text"><AskText text={under} headingShift={3} /></div>;
}
