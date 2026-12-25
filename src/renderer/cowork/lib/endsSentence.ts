/** Whether a title already ends as a sentence, so it can run into its body. */
export function endsSentence(title: string): boolean {
  return /[.!?…。！？]$/.test(title);
}
