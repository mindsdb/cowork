// What Home hands the composer to place: the text, an optional range to
// select, and whether to send it as if Send were pressed. The bump makes the
// same text placed twice a new request.
type Prefill = { text: string; bump: number; select?: [number, number]; send: boolean };

export const composerPrefillHandler = (setPrefill: (request: Prefill) => void) =>
  (text: string, select?: [number, number], send?: boolean) =>
    setPrefill({ text, bump: Date.now(), select, send: Boolean(send) });
