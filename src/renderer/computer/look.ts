/*
 * The widget's look follows the app's: its theme (light or dark) and its skin,
 * read from the storage the app's window writes them to (anton.theme,
 * anton.skin), so the app's tokens give the widget the person's accent.
 * Without a saved theme the widget is dark, as the app is on first paint.
 */

type Store = Pick<Storage, 'getItem'> | null | undefined;

export function applyLook(body: HTMLElement, storage: Store, skin: () => string): void {
  let theme: 'light' | 'dark' = 'dark';
  try {
    const saved = storage?.getItem('anton.theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch { /* storage refused: dark */ }
  body.dataset.theme = theme;
  body.dataset.skin = skin();
}
