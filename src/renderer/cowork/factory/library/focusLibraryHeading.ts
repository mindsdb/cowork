/* Moves focus to a Library view's heading. */
export function focusLibraryHeading(container: HTMLElement | null) {
  const heading = container?.querySelector('h1');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus();
  }
}
