// xterm measures its character grid from a numeric size in CSS pixels.
export function terminalFontSize() {
  const size = getComputedStyle(document.body).getPropertyValue('--text-13').trim();
  const pixels = Number.parseFloat(size);
  return size.endsWith('px') && pixels > 0 && Number.isFinite(pixels) ? pixels : 13;
}
