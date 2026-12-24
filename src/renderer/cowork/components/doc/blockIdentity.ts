export type DocBlock = { id: string; type: string; v?: number; by?: string; [field: string]: unknown };

export const TEXT_TYPES = ['paragraph', 'heading', 'bullet', 'numbered', 'task', 'quote', 'callout'];
export const LIST_TYPES = ['bullet', 'numbered', 'task'];

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A fresh id in the server's shape (`b_` + 8 chars), so the server keeps it. */
export function newId(prefix = 'b_') {
  let id = '';
  // Six random bits per draw, kept only below 36, so every character is equally likely.
  while (id.length < 8) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if ((b & 63) < ALPHABET.length) id += ALPHABET[b & 63];
    }
  }
  return prefix + id.slice(0, 8);
}

export const isTextBlock = (b?: Pick<DocBlock, 'type'> | null) => !!b && TEXT_TYPES.includes(b.type);
export const isListBlock = (b?: Pick<DocBlock, 'type'> | null) => !!b && LIST_TYPES.includes(b.type);
