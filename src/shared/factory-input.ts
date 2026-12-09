/** Wire offsets count Unicode code points, matching the sidecar's Python strings. */
export interface WindowSpan {
  start: number;
  end: number;
  origin: 'typed' | 'pasted';
}

export const MAX_INPUT_SPANS = 128; // Mirrored in cowork-server's input_contracts.py.
